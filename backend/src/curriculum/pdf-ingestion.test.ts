import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import express from 'express';
import { createServer, request } from 'http';
import { AddressInfo } from 'net';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { CurriculumService } from './curriculum.service';
import { findPdfUnitStarts, readMultiLessonPdf, scanPdfPageVisuals, splitPdfUnits, validatePdfUnits, PdfSourcePage } from './multi-lesson-pdf';
import { describePdfVisuals } from './pdf-visuals';
import { isScannedQuestionBankPage, readScannedQuestionBankPages } from './question-bank';
import { matchQuestionBankSections } from './question-bank-split';
import { nativePdfLayout } from './native-pdf';
import { renderMaskHeavyPage } from './pdf-render-worker';
import { PDF_MAX_BYTES, receivePdf, streamPdfOperation } from './pdf-transfer';
import { LlmService } from '../llm/llm.service';

async function samplePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText('Unit 1 Plants', { font, size: 24, y: 740 });
  pdf.addPage();
  const diagram = pdf.addPage();
  diagram.drawText('Roots absorb water', { font, y: 700 });
  diagram.drawRectangle({ x: 100, y: 100, width: 100, height: 100, color: rgb(0, 0.5, 0) });
  const canvas = createCanvas(40, 40);
  canvas.getContext('2d').fillRect(5, 5, 30, 30);
  const image = await pdf.embedPng(canvas.toBuffer('image/png'));
  diagram.drawImage(image, { x: 300, y: 100, width: 50, height: 50 });
  pdf.addPage().drawText('Unit 2 Forces', { font, size: 24, y: 740 });
  return Buffer.from(await pdf.save());
}

test('content-stream visual scan matches pdf.js without decoding page images', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const textOnly = pdf.addPage();
  textOnly.drawText('Plain unit text', { font, y: 700 });
  const tricky = pdf.addPage();
  tricky.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream('% 0 0 10 10 re f\nBT /F1 12 Tf 72 700 Td (m l c re h \\) BI \\( Do) Tj <72652066> Tj ET\n')));
  pdf.addPage().drawRectangle({ x: 100, y: 100, width: 100, height: 100 });
  const canvas = createCanvas(20, 20);
  canvas.getContext('2d').fillRect(0, 0, 20, 20);
  pdf.addPage().drawImage(await pdf.embedPng(canvas.toBuffer('image/png')), { x: 50, y: 50, width: 20, height: 20 });
  const inner = await PDFDocument.create();
  inner.addPage([200, 200]).drawCircle({ x: 100, y: 100, size: 40 });
  pdf.addPage().drawPage(await pdf.embedPage(inner.getPage(0)));
  const data = Buffer.from(await pdf.save());
  const expected = [false, false, true, true, true];
  assert.deepEqual(await scanPdfPageVisuals(data), expected);
  assert.deepEqual((await readMultiLessonPdf(data)).map((page) => !!page.hasVisuals), expected);
});

test('PDF text/visual extraction preserves blank pages and indexes raster/vector evidence by source page', async () => {
  const data = await samplePdf();
  const source = await readMultiLessonPdf(data);
  assert.equal(source.length, 4);
  assert.equal(source[1].pageNumber, 2);
  assert.equal(source[1].text, '');
  assert.match(source[2].text, /Roots absorb water/);
  assert.equal(source[2].hasVisuals, true);
  let calls = 0;
  const llm: Pick<LlmService, 'query'> = {
    async query(messages, options) {
      calls++;
      assert(Array.isArray(messages));
      assert.match(messages[1].content, /page 3/);
      assert.equal(options?.requireModelResponse, true);
      const image = Buffer.from(options?.imageBase64List?.[0] || '', 'base64');
      assert.deepEqual([...image.subarray(0, 4)], [137, 80, 78, 71]);
      return JSON.stringify({ description: 'A green square beside a small dark square illustrates the plant diagram.' });
    },
  };
  const pages = await describePdfVisuals(data, source, llm);
  assert.equal(calls, 1);
  assert.match(pages[2].text, /AI-interpreted PDF visual evidence, page 3/);
  assert.match(pages[2].text, /green square/);
  assert.equal(pages[3].text, source[3].text);
  const service: CurriculumService = Object.create(CurriculumService.prototype);
  Object.assign(service, { llm });
  const manual = await service['extractPdfPages'](data);
  assert.equal(manual.pageCount, 4);
  assert.equal(manual.pages[2].pageNumber, 3);
  assert.match(manual.pages[2].text, /green square/);

  const units = [
    { page: 1, endPage: 3, title: 'Plants', heading: 'Unit 1 Plants', number: 1, kind: 'unit' },
    { page: 4, endPage: 4, title: 'Forces', heading: 'Unit 2 Forces', number: 2, kind: 'unit' },
  ];
  const split = [];
  for await (const document of splitPdfUnits(data, source, units)) split.push(document);
  const secondPages = await readMultiLessonPdf(split[1].data);
  await describePdfVisuals(split[1].data, secondPages, llm);
  assert.equal(calls, 2, 'the second unit must not receive the first unit diagram');
  assert.doesNotMatch(secondPages[0].text, /Roots/);
});

test('question-bank upload reads image-only and mixed pages without changing textbook PDF handling', async () => {
  const pdf = await PDFDocument.create();
  const canvas = createCanvas(200, 200);
  canvas.getContext('2d').fillRect(20, 20, 100, 100);
  const image = await pdf.embedPng(canvas.toBuffer('image/png'));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawImage(image, { x: 40, y: 40, width: 200, height: 200 });
  const searchable = pdf.addPage();
  searchable.drawText('Readable questions on this page remain in their original text layer. '.repeat(3), { font, y: 700 });
  const sparse = pdf.addPage();
  sparse.drawText('3', { font, y: 20 });
  sparse.drawImage(image, { x: 40, y: 40, width: 200, height: 200 });
  pdf.addPage();
  const data = Buffer.from(await pdf.save());
  const calls: number[] = [];
  const llm: Pick<LlmService, 'query'> = {
    async query(messages, options) {
      const page = Number(/page (\d+)/.exec(JSON.stringify(messages))![1]);
      calls.push(page);
      assert(options?.imageBase64List?.[0]);
      return JSON.stringify(page === 1
        ? { status: 'readable', text: '1. कोण किती आहे? 2 + 3 = 5', description: 'A labelled triangle.' }
        : { status: 'readable', text: '2. Find the value of x.', description: '' });
    },
  };
  const source = await readMultiLessonPdf(data);
  assert.deepEqual(source.filter(isScannedQuestionBankPage).map((page) => page.pageNumber), [1, 3]);
  const service: CurriculumService = Object.create(CurriculumService.prototype);
  Object.assign(service, { llm });
  const pages = await service['extractQuestionBankPdfPages'](data);
  assert.deepEqual(calls.sort(), [1, 3]);
  assert.deepEqual(pages.map((page) => page.pageNumber), [1, 2, 3, 4]);
  assert.match(pages[0].text, /कोण.*2 \+ 3 = 5/);
  assert.match(pages[0].text, /AI-interpreted PDF visual evidence, page 1/);
  assert.match(pages[1].text, /Readable questions on this page/);
  assert.match(pages[2].text, /Find the value/);

  const scannedOnly = await PDFDocument.create();
  scannedOnly.addPage().drawImage(await scannedOnly.embedPng(canvas.toBuffer('image/png')), { x: 40, y: 40, width: 200, height: 200 });
  const imagePdf = Buffer.from(await scannedOnly.save());
  await assert.rejects(readMultiLessonPdf(imagePdf), /No readable text/);
  assert.match((await service['extractQuestionBankPdfPages'](imagePdf))[0].text, /कोण/);
});

test('scanned question-bank pages fail explicitly on unreadable or invalid output and retain long pages', async () => {
  const pdf = await PDFDocument.create();
  const canvas = createCanvas(20, 20);
  canvas.getContext('2d').fillRect(1, 1, 18, 18);
  pdf.addPage().drawImage(await pdf.embedPng(canvas.toBuffer('image/png')), { x: 40, y: 40, width: 100, height: 100 });
  const data = Buffer.from(await pdf.save());
  const source = await readMultiLessonPdf(data, { allowImageOnly: true });
  const reader = (reply: string): Pick<LlmService, 'query'> => ({ query: async () => reply });
  await assert.rejects(readScannedQuestionBankPages(data, source, reader('invalid')), /scanned question-bank PDF page 1/);
  await assert.rejects(readScannedQuestionBankPages(data, source, reader(JSON.stringify({ status: 'unreadable', text: '', description: '' }))), /page 1.*reliably/);
  const blank = await readScannedQuestionBankPages(data, source, reader(JSON.stringify({ status: 'blank', text: '', description: '' })));
  assert.deepEqual(blank, []);
  const longText = `${'a'.repeat(8800)} ${'b'.repeat(1200)}`;
  const long = await readScannedQuestionBankPages(data, source, reader(JSON.stringify({ status: 'readable', text: longText, description: '' })));
  assert.equal(long.map((page) => page.text).join(' '), longText);
  assert(long.every((page) => page.pageNumber === 1 && page.text.length <= 9000));
});

const bankUnits = [{ id: 'existing-sequences', title: 'Sequences' }, { id: 'existing-circles', title: 'Circles' }];
const bankSections = [
  { unit: 1, startPage: 2, endPage: 3, heading: 'Sequences' },
  { unit: 2, startPage: 4, endPage: 4, heading: 'Circles' },
];

test('multi-Unit bank matching rejects overlapping, out-of-range, duplicate, unknown and unverified chapters', async () => {
  const pages = ['Cover', 'Sequences', 'More sequences', 'Circles'].map((text, i) => ({ pageNumber: i + 1, text }));
  for (const second of [
    { startPage: 2 }, { startPage: 5 }, { unit: 1 }, { unit: 3 }, { heading: 'Imaginary heading' },
  ]) {
    const llm = { query: async () => JSON.stringify({ sections: [bankSections[0], { ...bankSections[1], ...second }] }) };
    await assert.rejects(matchQuestionBankSections(llm, bankUnits, pages, pages.length), /Could not safely match/);
  }
  const single = { query: async () => JSON.stringify({ sections: [bankSections[0], { ...bankSections[1], unit: null }] }) };
  await assert.rejects(matchQuestionBankSections(single, bankUnits, pages, pages.length), /fewer than two/);
});

test('multi-Unit bank matching follows edition-renamed, garbled scanned chapters and skips chapters without a Unit', async () => {
  const pages = [
    'CONTENTS\n1. Arithmetic Sequences 2\n2. Circles 4\n3. Polynomials 6\n4. Mensuration 7',
    'wr RR METIC SEQUENCES Points to Remember', 'Answers 1. 15', 'CIRCLES Points to Remember', 'Answers',
    'Points to Remember p(x) = (x - 2)(x - 3)', 'MENSURATION', 'Answers', 'Index',
  ].map((text, i) => ({ pageNumber: i + 1, text }));
  const units = [
    { id: 'u-seq', title: 'Arithmetic Sequences' }, { id: 'u-circle', title: 'Circles and Angles' },
    { id: 'u-poly', title: 'Polynomials And Equations' },
  ];
  const llm = { query: async () => JSON.stringify({ lastQuestionPage: 8, sections: [
    { startPage: 2, heading: '1. Arithmetic Sequences', unit: 1 }, { startPage: 4, heading: 'Circles', unit: 2 },
    { startPage: 6, heading: 'Polynomials', unit: 3 }, { startPage: 7, heading: 'Mensuration', unit: null },
  ] }) };
  assert.deepEqual(await matchQuestionBankSections(llm, units, pages, pages.length), {
    sections: [
      { unitId: 'u-seq', title: 'Arithmetic Sequences', startPage: 2, endPage: 3 },
      { unitId: 'u-circle', title: 'Circles and Angles', startPage: 4, endPage: 5 },
      { unitId: 'u-poly', title: 'Polynomials And Equations', startPage: 6, endPage: 6 },
    ],
    unmatched: [{ heading: 'Mensuration', startPage: 7, endPage: 8 }],
  });
});

test('multi-Unit bank import publishes separate searchable and scanned PDFs against existing Units after review', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const words of ['Cover', 'Sequences', 'Find the next term.']) pdf.addPage().drawText(words, { font, y: 700 });
  const canvas = createCanvas(200, 200);
  canvas.getContext('2d').fillRect(20, 20, 100, 100);
  pdf.addPage().drawImage(await pdf.embedPng(canvas.toBuffer('image/png')), { x: 40, y: 40, width: 200, height: 200 });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'academix-bank-test-'));
  const filePath = path.join(directory, 'mixed.pdf');
  await fs.writeFile(filePath, await pdf.save());
  const service: CurriculumService = Object.create(CurriculumService.prototype);
  const llm: Pick<LlmService, 'query'> = {
    async query(messages, options) {
      if (options?.imageBase64List?.length) return JSON.stringify({ status: 'readable', text: 'Circles\nFind the circumference.', description: '' });
      if (!Array.isArray(messages)) throw new Error('Expected prompt messages');
      if (messages[0].content.includes('top-level chapters')) return JSON.stringify({ sections: bankSections });
      const body = messages[1].content;
      assert(!body.includes('Cover'));
      assert(!body.includes('[Page 4]'));
      const circles = body.includes('Find the circumference.');
      return JSON.stringify({ questions: [{ number: '1', question: circles ? 'Find the circumference.' : 'Find the next term.', answer: '', marks: 0, page: circles ? 1 : 2 }], answerKey: [] });
    },
  };
  const saved: Buffer[] = [];
  const linked: [string, string][] = [];
  const relativePages: number[] = [];
  const completed: string[][] = [];
  const warm: string[] = [];
  const previews = new Map<string, { staged?: { sourcePath: string } | null }>();
  const removed: string[] = [];
  let failSecondLink = true;
  const ownerUnits = bankUnits.map((unit) => ({ ...unit, is_active: true, subject: 'Mathematics', class_name: 'Class 10' }));
  Object.assign(service, {
    llm, bankImportPreviews: previews, validateOwnerTarget: async () => undefined, ownerUnits: async () => ownerUnits,
    savePdfUpload: (_input: unknown, data: Buffer) => { saved.push(data); return { relativeUrl: `/bank-${saved.length}` }; },
    removeStoredFile: (url: string) => removed.push(url),
    createQuestionBankRecord: async () => `bank-${saved.length}`,
    linkQuestionBankToUnit: async (bankId: string, unitId: string) => {
      if (failSecondLink && unitId === 'existing-circles') throw new Error('Link could not be saved');
      linked.push([bankId, unitId]);
    },
    insertQuestionBankItems: async (_id: string, items: Array<{ page: number }>) => relativePages.push(items[0].page),
    warmUploadedQuestionBank: (_target: unknown, id: string) => warm.push(id),
    db: { client: { from: (table: string) => ({
      update: (values: { status?: string }) => ({
        eq: async () => ({}), in: async (_column: string, ids: string[]) => { if (values.status === 'completed') completed.push(ids); return {}; },
      }),
      delete: () => ({ in: async (_column: string, ids: string[]) => { if (table === 'curriculum_question_banks') removed.push(...ids); return {}; } }),
    }) } },
  });
  try {
    const preview = await service.previewQuestionBankPdf({
      filePath, ownerId: 'owner-a', target: { column: 'curriculum_syllabus', value: 'kerala' }, subject: 'Mathematics', className: 'Class 10',
    });
    assert.deepEqual(preview.excludedPages, [1]);
    assert.deepEqual(preview.unmatched, []);
    assert.deepEqual(preview.sections.map((s) => [s.unitId, s.startPage, s.endPage]), [
      ['existing-sequences', 2, 3], ['existing-circles', 4, 4],
    ]);
    assert.equal(saved.length, 0);
    await assert.rejects(service.publishQuestionBankPdf('owner-b', preview.previewId, true), /no longer available/);
    await assert.rejects(service.publishQuestionBankPdf('owner-a', preview.previewId, false), /Review/);
    await assert.rejects(service.publishQuestionBankPdf('owner-a', preview.previewId, true), /Link could not be saved/);
    assert.deepEqual(completed, []);
    assert.deepEqual(warm, []);
    assert.deepEqual(removed, ['bank-1', 'bank-2', '/bank-1', '/bank-2']);

    failSecondLink = false;
    const result = await service.publishQuestionBankPdf('owner-a', preview.previewId, true);
    assert.deepEqual(linked.slice(-2), [['bank-3', 'existing-sequences'], ['bank-4', 'existing-circles']]);
    assert.deepEqual(relativePages.slice(-2), [2, 1]);
    assert.deepEqual(completed, [['bank-3', 'bank-4']]);
    assert.deepEqual(warm, ['bank-3', 'bank-4']);
    assert.deepEqual(result.banks.map((bank) => bank.questionCount), [1, 1]);
    assert.deepEqual((await readMultiLessonPdf(saved[2])).map((page) => page.text), ['Sequences', 'Find the next term.']);
    assert.equal((await readMultiLessonPdf(saved[3], { allowImageOnly: true }))[0].imageOnly, true);
    assert.deepEqual(await service.publishQuestionBankPdf('owner-a', preview.previewId, true), result);
    assert.equal(saved.length, 4);
  } finally {
    for (const preview of previews.values()) {
      if (preview.staged) await fs.rm(path.dirname(preview.staged.sourcePath), { recursive: true, force: true });
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('image interpretation failures reject indexing rather than silently claiming success', async () => {
  const data = await samplePdf();
  const pages = await readMultiLessonPdf(data);
  await assert.rejects(describePdfVisuals(data, pages, { query: async () => 'not JSON' }), /PDF page 3/);
  await assert.rejects(describePdfVisuals(data, pages, { query: async () => '{"description":42}' }), /invalid description/);
});

test('isolated tiled rendering preserves complete page pixels and reports invalid pages', async () => {
  const data = await samplePdf();
  const pages = await readMultiLessonPdf(data);
  const { renderPdfPages } = await import('./pdf-visuals');
  let expected = Buffer.alloc(0);
  for await (const rendered of renderPdfPages(data, [pages[2]])) expected = Buffer.from(rendered.imageBase64, 'base64');
  const actual = await renderMaskHeavyPage(data, 3, 1600, false);
  const pixels = async (buffer: Buffer) => {
    const image = await loadImage(buffer);
    const canvas = createCanvas(image.width, image.height);
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.getContext('2d').getImageData(0, 0, image.width, image.height).data;
  };
  assert.deepEqual(await pixels(actual), await pixels(expected));
  await assert.rejects(renderMaskHeavyPage(data, 99, 1600, false), /Could not safely render PDF page 99/);
});
test('binary upload accepts exactly 100 MiB, rejects larger or non-PDF input and cleans temporary files', async (t) => {
  const app = express();
  let savedPath = '';
  let transferDone: Promise<unknown> = Promise.resolve();
  app.post('/pdf', (req, res) => {
    transferDone = receivePdf(req, (filePath) => streamPdfOperation(res, async () => {
      savedPath = filePath;
      return { success: true, bytes: (await fs.stat(filePath)).size };
    })).catch((error: Error) => {
      if (!res.destroyed) res.status(400).json({ error: error.message });
    });
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const port = (server.address() as AddressInfo).port;
  async function send(bytes: number, header = '%PDF-', contentLength = true): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port, path: '/pdf', method: 'POST',
        headers: { 'Content-Type': 'application/pdf', ...(contentLength ? { 'Content-Length': bytes } : {}) },
      }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve(body));
        res.on('error', reject);
      });
      req.on('error', reject);
      const chunks = async function* () {
        yield Buffer.from(header);
        const block = Buffer.alloc(1024 * 1024, 32);
        for (let remaining = bytes - header.length; remaining > 0; remaining -= block.length) {
          yield block.subarray(0, Math.min(remaining, block.length));
        }
      };
      void pipeline(Readable.from(chunks()), req).catch(reject);
    });
  }
  const accepted = await send(PDF_MAX_BYTES);
  await transferDone;
  assert.equal(JSON.parse(accepted.trim()).result.bytes, PDF_MAX_BYTES);
  await assert.rejects(fs.stat(path.dirname(savedPath)), { code: 'ENOENT' });
  assert.match(await send(PDF_MAX_BYTES + 1), /100 MB/);
  assert.match(await send(8, 'NOTPDF'), /not a valid PDF/);
  const chunkedOversize = await send(PDF_MAX_BYTES + 1, '%PDF-', false).catch((error: Error) => error.message);
  assert.match(chunkedOversize, /100 MB|socket hang up|ECONNRESET|EPIPE|Premature close/);
});

test('only one memory-heavy school PDF operation runs at once and failures release the slot', async () => {
  const service: CurriculumService = Object.create(CurriculumService.prototype);
  let release!: () => void;
  const active = service.withPdfProcessing(() => new Promise<void>((resolve) => { release = resolve; }));
  await assert.rejects(service.withPdfProcessing(async () => {}), /Another PDF/);
  release();
  await active;
  await assert.rejects(service.withPdfProcessing(async () => { throw new Error('test failure'); }), /test failure/);
  assert.equal(await service.withPdfProcessing(async () => 'ready'), 'ready');
});

test('multi-unit PDF embeddings use bounded parallel batches while preserving source order and waiting for failures', async () => {
  const service: CurriculumService = Object.create(CurriculumService.prototype);
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  Object.assign(service, { embeddings: { async embed(text: string) {
    active++;
    calls++;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, text === '0' ? 10 : 2));
    active--;
    return [Number(text)];
  } } });
  const chunks = Array.from({ length: 9 }, (_, i) => ({ text: String(i), pageNumber: Math.floor(i / 3) + 1 }));
  const result = await service['embedPdfChunks'](chunks);
  assert.equal(maxActive, 4);
  assert.deepEqual(result.map((chunk) => chunk.embedding[0]), chunks.map((chunk) => Number(chunk.text)));
  assert.deepEqual(result.map((chunk) => chunk.pageNumber), chunks.map((chunk) => chunk.pageNumber));
  calls = 0;
  Object.assign(service, { embeddings: { async embed(text: string) {
    calls++;
    active++;
    await new Promise((resolve) => setTimeout(resolve, text === '0' ? 1 : 10));
    active--;
    if (text === '0') throw new Error('embedding failed');
    return [0];
  } } });
  await assert.rejects(service['embedPdfChunks'](chunks), /embedding failed/);
  assert.equal(calls, 4);
  assert.equal(active, 0);
});

test('boundary review distinguishes previous physical pages and still rejects unsafe shared-page headings', async () => {
  const pages: PdfSourcePage[] = [
    { pageNumber: 1, height: 800, text: 'Unit 1 Plants\nRoots absorb water.', lines: [
      { text: 'Unit 1 Plants', size: 24, y: 740 }, { text: 'Roots absorb water.', size: 12, y: 650 },
    ] },
    { pageNumber: 2, height: 800, text: 'Plant teaching continues here.', lines: [
      { text: 'Plant teaching continues here.', size: 12, y: 650 },
    ] },
    { pageNumber: 3, height: 800, text: 'Unit 2 Forces\nA force is a push or pull.', lines: [
      { text: 'Unit 2 Forces', size: 24, y: 740 }, { text: 'A force is a push or pull.', size: 12, y: 650 },
    ] },
  ];
  const llm: Pick<LlmService, 'query'> = {
    async query(messages) {
      assert(Array.isArray(messages));
      if (messages[0].content.includes('MISSED')) return '{"verified":true}';
      const payload = JSON.parse(messages[1].content);
      assert.equal(payload.boundaries[1].previousPage.page, 2);
      assert.equal(payload.boundaries[1].previousPage.text, pages[1].text);
      assert.equal(payload.boundaries[1].boundaryPage.page, 3);
      assert.equal(payload.boundaries[1].boundaryPage.text, pages[2].text);
      return JSON.stringify({ units: payload.starts });
    },
  };
  assert.equal((await validatePdfUnits(pages, llm)).length, 2);
  const unsafe = pages.map((page) => ({ ...page, lines: page.lines.map((line) => ({ ...line })) }));
  unsafe[2].lines[0].y = 300;
  await assert.rejects(validatePdfUnits(unsafe, llm), /inside a page/);
});

async function decorativeTextbook() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const titles = ['Number Patterns', 'Shapes and Measures', 'Number Patterns and Algebra', 'Counting Outcomes', 'Solving Equations', 'Triangle Ratios', 'Grid Positions'];
  pdf.addPage([600, 800]).drawText('A synthetic textbook', { font, size: 12, x: 60, y: 700 });
  const contents = pdf.addPage([600, 800]);
  for (const dy of [0, 1.1]) contents.drawText('CONTENTS', { font: bold, size: 40, x: 120, y: 750 + dy });
  titles.forEach((title, i) => {
    const y = 680 - i * 75;
    for (const dy of [0, 1.1]) contents.drawText(String(i + 1), { font: bold, size: 34, x: 70, y: y + dy });
    contents.drawText(i === 2 ? 'Number Patterns' : title, { font, size: 20, x: 160, y: i === 2 ? y + 20 : y });
    if (i === 2) contents.drawText('and Algebra', { font, size: 20, x: 160, y });
    contents.drawText(String(i * 2 + 1), { font, size: 18, x: 520, y });
    const opener = pdf.addPage([600, 800]);
    opener.drawText(`${title} X`, { font, size: 10, x: 60, y: 770 });
    for (const dy of [0, 1.1]) {
      opener.drawText(String(i + 1), { font: bold, size: 69, x: 70, y: 650 + dy });
      const heading = i === 2 ? ['Number Patterns', 'and', 'Algebra'] : [title];
      heading.forEach((line, n) => {
        let x = 170;
        for (const word of line.split(' ')) {
          opener.drawText(word[0].toUpperCase(), { font: bold, size: 30, x, y: 660 + (i === 2 ? 30 - n * 30 : 0) + dy });
          x += bold.widthOfTextAtSize(word[0].toUpperCase(), 30);
          opener.drawText(word.slice(1).toLowerCase(), { font: bold, size: 21, x, y: 660 + (i === 2 ? 30 - n * 30 : 0) + dy });
          x += bold.widthOfTextAtSize(word.slice(1).toLowerCase(), 21) + 10;
        }
      });
    }
    for (let n = 0; n < 10; n++) opener.drawText('Unit teaching content.', { font, size: 12, x: 60, y: 520 - n * 20 });
    const exercise = pdf.addPage([600, 800]);
    exercise.drawText('99', { font: bold, size: 40, x: 60, y: 680 });
    exercise.drawText('Find the missing value', { font: bold, size: 20, x: 160, y: 680 });
    for (let n = 0; n < 10; n++) exercise.drawText('Continue the same unit.', { font, size: 12, x: 60, y: 520 - n * 20 });
  });
  return { data: Buffer.from(await pdf.save()), titles };
}

test('contents anchor seven shadowed small-cap openings, wrapped titles and printed-page offsets, not exercise numbers', async () => {
  const { data, titles } = await decorativeTextbook();
  const pages = await readMultiLessonPdf(data);
  assert.equal(pages[1].lines[0].text, 'CONTENTS');
  assert.equal(pages[2].lines.filter((line) => line.text === '1').length, 1);
  assert(pages[2].lines.some((line) => line.text === 'Number Patterns'));
  const starts = findPdfUnitStarts(pages);
  assert.deepEqual(starts.map((unit) => unit.title), titles);
  assert.deepEqual(starts.map((unit) => [unit.number, unit.page, unit.printedPage]), titles.map((_, i) => [i + 1, i * 2 + 3, i * 2 + 1]));
  const batches: Array<[number, number]> = [];
  const llm: Pick<LlmService, 'query'> = {
    async query(messages, options) {
      assert(Array.isArray(messages));
      assert.equal(options?.responseFormat, 'json');
      assert.match(messages[0].content, /JSON/i);
      if (messages[0].content.includes('MISSED')) {
        const payload = JSON.parse(messages[1].content);
        assert.equal(payload.batch.totalPages, pages.length);
        assert.equal(payload.batch.startPage, payload.pageHeaders[0].page);
        assert.equal(payload.batch.endPage, payload.pageHeaders[payload.pageHeaders.length - 1].page);
        batches.push([payload.batch.startPage, payload.batch.endPage]);
      }
      if (!messages[0].content.includes('MISSED')) assert((options?.maxOutputTokens || 0) > 512);
      return messages[0].content.includes('MISSED') ? '{"verified":true}' : JSON.stringify({ units: JSON.parse(messages[1].content).starts });
    },
  };
  const units = await validatePdfUnits(pages, llm);
  assert.deepEqual(batches, [[1, 12], [13, 16]]);
  assert.deepEqual(units.map((unit) => [unit.page, unit.endPage]), titles.map((_, i) => [i * 2 + 3, i * 2 + 4]));
  await assert.rejects(validatePdfUnits(pages, { query: async () => '{"error":"An undetected unit starts in this batch."}' }), /undetected unit/);
  const replies = new Map<number, number>();
  const flaky: Pick<LlmService, 'query'> = {
    async query(messages, options) {
      assert(Array.isArray(messages));
      if (!messages[0].content.includes('MISSED')) return llm.query(messages, options);
      const start = JSON.parse(messages[1].content).batch.startPage;
      replies.set(start, (replies.get(start) || 0) + 1);
      return start === 1 && replies.get(start) === 1 ? '{"verified":false,"error":null}' : '{"verified":true}';
    },
  };
  assert.equal((await validatePdfUnits(pages, flaky)).length, 7);
  assert.deepEqual([...replies.entries()].sort(), [[1, 2], [13, 1]]);
  await assert.rejects(validatePdfUnits(pages, { query: async (messages) => Array.isArray(messages) && messages[0].content.includes('MISSED') ? '{}' : '' }), /header check was not confirmed/);
  const split = [];
  for await (const document of splitPdfUnits(data, pages, units)) split.push(document);
  assert.equal(split.length, 7);
  const first = await readMultiLessonPdf(split[0].data);
  assert.doesNotMatch(first.map((page) => page.text).join('\n'), /Shapes and Measures/);

  const missing = structuredClone(pages);
  missing[8].lines = missing[8].lines.filter((line) => line.y < 550 || line.y > 750);
  assert.throws(() => findPdfUnitStarts(missing), /could not be matched/);
  const repeated = structuredClone(pages);
  repeated[3].lines = structuredClone(pages[2].lines);
  assert.throws(() => findPdfUnitStarts(repeated), /could not be matched/);
  const inconsistent = structuredClone(pages);
  const secondEntry = inconsistent[1].lines.find((line) => line.text.includes('Shapes and Measures'))!;
  secondEntry.text = secondEntry.text.replace(/3$/, '4');
  assert.throws(() => findPdfUnitStarts(inconsistent), /page numbers.*disagree/);
  const sharedPage = structuredClone(pages);
  sharedPage[2].lines.push({ text: 'Unit 2 Shapes and Measures', size: 24, y: 200 });
  assert.throws(() => findPdfUnitStarts(sharedPage), /inside a page/);
});

test('scanned ending pages require visual confirmation of unrelated back matter; scanned unit content still requires OCR', async () => {
  const pdf = await PDFDocument.load(await samplePdf());
  const canvas = createCanvas(300, 150);
  const context = canvas.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0, 0, 300, 150);
  context.fillStyle = 'black';
  context.fillText('Publisher notice', 20, 40);
  const image = await pdf.embedPng(canvas.toBuffer('image/png'));
  pdf.addPage().drawImage(image, { x: 60, y: 500, width: 300, height: 150 });
  const data = Buffer.from(await pdf.save());
  const pages = await readMultiLessonPdf(data);
  assert.equal(pages[4].imageOnly, true);
  let images = 0;
  const llm: Pick<LlmService, 'query'> = {
    async query(messages, options) {
      assert(Array.isArray(messages));
      if (options?.imageBase64List?.length) {
        images++;
        const payload = JSON.parse(messages[1].content);
        assert.equal(payload.page, 5);
        assert.deepEqual(payload.units, ['Plants', 'Forces']);
        return '{"nonTeaching":true,"category":"publication_notice","evidence":"Publisher notice heading"}';
      }
      if (messages[0].content.includes('MISSED')) {
        const payload = JSON.parse(messages[1].content);
        assert.equal(payload.pageHeaders[4].verifiedUnrelatedBackMatter, true);
        assert.equal(payload.excludedSuffixStartsAt, 5);
      }
      return messages[0].content.includes('MISSED') ? '{"verified":true}' : JSON.stringify({ units: JSON.parse(messages[1].content).starts });
    },
  };
  const units = await validatePdfUnits(pages, llm, data);
  assert.equal(images, 1);
  assert.equal(units[1].endPage, 4);
  await assert.rejects(validatePdfUnits(pages, { query: async () => '{"nonTeaching":false}' }, data), /could contain teaching material/);
  await assert.rejects(validatePdfUnits(pages, { query: async () => 'invalid' }, data), /Could not verify scanned ending/);
  await assert.rejects(validatePdfUnits(pages, { query: async () => '{"nonTeaching":true,"category":"answer_key","evidence":"answers"}' }, data), /could contain teaching material/);
  const interior = structuredClone(pages);
  interior[1].imageOnly = true;
  await assert.rejects(validatePdfUnits(interior, llm, data), /Page 2 is image-only/);
});

test('a readable scanned teaching suffix is retained and OCR text reaches indexing', async () => {
  const pdf = await PDFDocument.load(await samplePdf());
  const canvas = createCanvas(1000, 600);
  const context = canvas.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0, 0, 1000, 600);
  context.fillStyle = 'black';
  context.font = '28px sans-serif';
  context.fillText('Children have the right to education and protection.', 30, 70);
  context.fillText('Every child deserves respect and equal opportunity.', 30, 120);
  context.fillText('Schools must provide a safe environment for learning.', 30, 170);
  context.fillText('Children can express their views and participate.', 30, 220);
  const image = await pdf.embedPng(canvas.toBuffer('image/png'));
  pdf.addPage().drawImage(image, { x: 20, y: 150, width: 550, height: 330 });
  const data = Buffer.from(await pdf.save());
  const pages = await readMultiLessonPdf(data);
  const llm: Pick<LlmService, 'query'> = {
    async query(messages, options) {
      assert(Array.isArray(messages));
      if (options?.imageBase64List) return '{"nonTeaching":false}';
      return messages[0].content.includes('MISSED') ? '{"verified":true}' : JSON.stringify({ units: JSON.parse(messages[1].content).starts });
    },
  };
  const units = await validatePdfUnits(pages, llm, data);
  assert.equal(units[1].endPage, 5);
  assert.equal(pages[4].text, '');
  assert.match(pages[4].ocrText || '', /right to education/);
  const { nativeTeachingPages } = await import('./native-pdf');
  assert.match((await nativeTeachingPages(data, pages))[4].text, /right to education/);
});

test('running "Unit N : Title" headers anchor large-title openers when the contents layout is scrambled', () => {
  const titles = ['Nomenclature of Organic Compounds', 'Chemical Reactions', 'Gas Laws and Mole Concept'];
  const page = (pageNumber: number, lines: Array<[string, number, number]>): PdfSourcePage => ({
    pageNumber, height: 750, text: lines.map(([text]) => text).join('\n'), lines: lines.map(([text, size, y]) => ({ text, size, y })),
  });
  const body: Array<[string, number, number]> = Array.from({ length: 8 }, (_, i) => ['Teaching content continues here.', 13, 500 - i * 20]);
  const pages: PdfSourcePage[] = [
    page(1, [['Unit 1 : Nomenclature of Organic Compounds', 11, 709], ['Foreword', 16, 630], ...body]),
    page(2, [['CONTENTS', 22, 645], ['NOMENCLATURE OF ORGANIC', 17, 599], ['COMPOUNDS 03', 18, 581], ['01', 15, 575], ['02 CHEMICAL REACTIONS 05', 18, 526], ['GAS LAWS AND MOLE CONCEPT 07', 18, 420], ['03', 15, 414]]),
  ];
  titles.forEach((title, i) => {
    const header = `Unit${i ? ' ' : ''}${i + 1} : ${i === 0 ? 'Nomenclature of O rganic Compounds' : title}`;
    pages.push(page(pages.length + 1, [[header, 11, 709], [title.toUpperCase(), 25, 615], ...body]));
    pages.push(page(pages.length + 1, [['Chemistry Standard-X', 11, 709], ['1. Exercise heading', 20, 660], ...body]));
    pages.push(page(pages.length + 1, [[`Unit ${i + 1} : ${title}`, 11, 709], ...body]));
  });
  const starts = findPdfUnitStarts(pages);
  assert.deepEqual(starts.map((start) => [start.number, start.page, start.title]), titles.map((title, i) => [i + 1, 3 + i * 3, title]));

  const misplaced = structuredClone(pages);
  misplaced[misplaced.length - 1].lines[0].text = 'Unit 1 : Nomenclature of Organic Compounds';
  assert.throws(() => findPdfUnitStarts(misplaced), /could not be matched|No clear|out of order|disagree/);
});

test('contents page ranges anchor unit openers and give every reviewer the inner-piece hierarchy', async () => {
  const page = (pageNumber: number, rows: Array<[string, number, number]>): PdfSourcePage => ({
    pageNumber, height: 750, text: rows.map(([text]) => text).join('\n'),
    lines: rows.map(([text, size, y]) => ({ text, size, y })),
  });
  const body: Array<[string, number, number]> = Array.from({ length: 8 }, (_, i) => ['Teaching text', 12, 400 - i * 20]);
  const pages = [
    page(1, [['Contents Pages', 22, 700], ['Unit I First Topic 3-4', 18, 650],
      ['In the Attic 4', 15, 620], ['Unit II Second Topic 5-6', 18, 580], ['Worksheet 7-8', 15, 500]]),
    page(2, [['CLASS X UNIT-I', 12, 710], ...body]),
    page(3, [['FIRST TOPIC', 32, 620], ...body]),
    page(4, [['CLASS X UNIT-I', 12, 710], ['In the Attic', 30, 620], ...body]),
    page(5, [['Second', 30, 620], ['Topic', 30, 580], ...body]),
    page(6, [['CLASS X UNIT-I', 12, 710], ...body]),
  ];
  assert.deepEqual(findPdfUnitStarts(pages).map((start) => [start.page, start.title, start.heading]),
    [[3, 'First Topic', 'FIRST TOPIC'], [5, 'Second Topic', 'Second Topic']]);
  const llm: Pick<LlmService, 'query'> = {
    async query(messages) {
      assert(Array.isArray(messages));
      const payload = JSON.parse(messages[1].content);
      assert.deepEqual(payload.contentsPages, [{ page: 1, text: pages[0].text }]);
      if (messages[0].content.includes('MISSED')) {
        assert.match(payload.pageHeaders[3].headers, /In the Attic/);
        assert.doesNotMatch(payload.pageHeaders[3].headers, /CLASS X UNIT-I/);
        assert.deepEqual(payload.pageHeaders[3].runningHeaders, ['CLASS X UNIT-I']);
        return '{"verified":true}';
      }
      return JSON.stringify({ units: payload.starts });
    },
  };
  assert.deepEqual((await validatePdfUnits(pages, llm)).map((unit) => [unit.page, unit.endPage]), [[3, 4], [5, 6]]);
  const wrongOffset = structuredClone(pages);
  wrongOffset[0].lines[3].text = 'Unit II Second Topic 6-7';
  assert.throws(() => findPdfUnitStarts(wrongOffset), /ranges.*out of order/);
  const shiftedOpening = structuredClone(pages);
  shiftedOpening[4].lines = structuredClone(shiftedOpening[3].lines);
  shiftedOpening[5].lines = structuredClone(pages[4].lines);
  assert.throws(() => findPdfUnitStarts(shiftedOpening), /page numbers.*disagree/);
  const duplicate = structuredClone(pages);
  duplicate[3].lines = structuredClone(duplicate[2].lines);
  assert.throws(() => findPdfUnitStarts(duplicate), /could not be matched/);
  const missing = structuredClone(pages);
  missing[4].lines = structuredClone(missing[3].lines);
  assert.throws(() => findPdfUnitStarts(missing), /could not be matched/);
});

test('contents ranges support a separate chapter number and a duplicated rendered heading', () => {
  const page = (pageNumber: number, rows: Array<[string, number, number]>): PdfSourcePage => ({
    pageNumber, height: 750, text: rows.map(([text]) => text).join('\n'),
    lines: rows.map(([text, size, y]) => ({ text, size, y })),
  });
  const body: Array<[string, number, number]> = Array.from({ length: 8 }, (_, i) => ['Teaching text', 12, 400 - i * 20]);
  const pages = [
    page(1, [['CONTENTS', 20, 700], ['Humanism 3-4', 18, 650], ['1', 24, 645], ['2 Public Opinion 5-6', 24, 590]]),
    page(2, body),
    page(3, [['HUMANISM', 32, 620], ...body]),
    page(4, body),
    page(5, [['PUBLIC OPINIONPUBLIC OPINION', 30, 620], ...body]),
    page(6, body),
  ];
  assert.deepEqual(findPdfUnitStarts(pages).map((start) => [start.page, start.title]), [[3, 'Humanism'], [5, 'Public Opinion']]);
});

test('illustrated unit dividers match split contents rows, bottom titles and printed pages without mixing prose', async () => {
  const page = (pageNumber: number, rows: Array<[string, number, number]>, hasVisuals = false): PdfSourcePage => ({
    pageNumber, height: 750, hasVisuals, text: rows.map(([text]) => text).join('\n'),
    lines: rows.map(([text, size, y]) => ({ text, size, y })),
  });
  const header: [string, number, number] = ['Biology - X', 11, 716];
  const pages = [
    page(1, [['Contents', 30, 650], ['1 Genetics of Life 3', 24, 596], ['2 5', 21, 555],
      ['Paths of Evolution', 24, 550], ['3 Behind Sensations 7', 24, 490], ['Icons used in this textbook', 18, 420]]),
    page(2, [header, ['Teaching text', 12, 600]]),
    page(3, [header, ['Genetics of Life', 50, 67], ['3', 12, 30]], true),
    page(4, [header, ['Teaching text', 12, 600]]),
    page(5, [header, ['Paths of', 50, 346], ['Evolution', 50, 291], ['5', 12, 30]], true),
    page(6, [header, ['Teaching text', 12, 600]]),
    page(7, [header, ['Behind', 50, 137], ['Sensations', 50, 93], ['7', 12, 30]], true),
    page(8, [header, ['Extended activities', 18, 600], ['Final teaching text', 12, 550]]),
  ];
  assert.deepEqual(findPdfUnitStarts(pages).map((start) => [start.number, start.page, start.title]),
    [[1, 3, 'Genetics of Life'], [2, 5, 'Paths of Evolution'], [3, 7, 'Behind Sensations']]);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const source of pages) {
    const output = pdf.addPage([560, 750]);
    if (source.hasVisuals) output.drawRectangle({ x: 100, y: 400, width: 150, height: 150, color: rgb(0, .5, 0) });
    for (const line of source.lines) output.drawText(line.text, { font, size: line.size, x: 50, y: line.y });
  }
  let imageReview = false;
  const llm: Pick<LlmService, 'query'> = {
    async query(messages, options) {
      assert(Array.isArray(messages));
      if (messages[0].content.includes('MISSED')) return '{"verified":true}';
      const payload = JSON.parse(messages[1].content);
      assert.deepEqual(payload.illustratedBoundaryPages, [3, 5, 7]);
      assert.equal(options?.imageBase64List?.length, 3);
      imageReview = true;
      return JSON.stringify({ units: payload.starts });
    },
  };
  const data = Buffer.from(await pdf.save());
  assert.deepEqual((await validatePdfUnits(pages, llm, data)).map((unit) => [unit.page, unit.endPage]), [[3, 4], [5, 6], [7, 8]]);
  assert(imageReview);
  await assert.rejects(validatePdfUnits(pages, llm), /original PDF is required/);
  await assert.rejects(validatePdfUnits(pages, {
    async query(messages) {
      assert(Array.isArray(messages));
      return messages[0].content.includes('MISSED') ? '{"verified":true}' : '{"error":"The divider contains previous-unit material."}';
    },
  }, data), /previous-unit material/);
  const shared = structuredClone(pages);
  shared[4].lines.splice(1, 0, { text: 'Previous unit teaching material', size: 12, y: 600 });
  assert.throws(() => findPdfUnitStarts(shared), /could not be matched/);
  const duplicate = structuredClone(pages);
  duplicate[3].lines = structuredClone(pages[2].lines);
  duplicate[3].hasVisuals = true;
  assert.throws(() => findPdfUnitStarts(duplicate), /could not be matched/);
  const wrongFooter = structuredClone(pages);
  wrongFooter[6].lines[3].text = '8';
  assert.throws(() => findPdfUnitStarts(wrongFooter), /could not be matched/);
  const displacedContents = structuredClone(pages);
  displacedContents[0].lines[3].y = 500;
  assert.throws(() => findPdfUnitStarts(displacedContents), /could not be matched/);
});

test('Malayalam contents match numbered unit layouts, not large inner-piece titles', () => {
  const page = (pageNumber: number, rows: Array<[string, number, number]>): PdfSourcePage => ({
    pageNumber, height: 750, text: rows.map(([text]) => text).join('\n'),
    lines: rows.map(([text, size, y]) => ({ text, size, y })),
  });
  const body: Array<[string, number, number]> = Array.from({ length: 8 }, (_, i) => ['മലയാളം പാഠഭാഗം', 13, 350 - i * 20]);
  const pages = [
    page(1, [['1 ഭാഷ പൂത്തും 2', 18, 600], ['2 നമ്മുടെ ലോകം 4', 18, 500], ...body]),
    page(2, [['1', 42, 650], ['ഭാഷ പൂത്തും', 35, 550], ...body]),
    page(3, [['കഥ പറയുമ്പോൾ', 35, 550], ...body]),
    page(4, [['2', 42, 650], ['നമ്മുടെ ലോകം', 35, 550], ...body]),
  ];
  const layout = nativePdfLayout(pages)!;
  assert.equal(layout.language, 'mal');
  assert.deepEqual(layout.entries.map((entry) => [entry.number, entry.page]), [[1, 2], [2, 4]]);
  const wrongPage = structuredClone(pages);
  wrongPage[0].lines[1].text = '2 നമ്മുടെ ലോകം 3';
  assert.throws(() => nativePdfLayout(wrongPage), /page numbers disagree/);
  const missing = structuredClone(pages);
  missing[3].lines = missing[2].lines;
  assert.throws(() => nativePdfLayout(missing), /could not be matched/);
  const shared = structuredClone(pages);
  shared[3].lines.push({ text: 'Previous unit teaching text', size: 13, y: 590 });
  assert.throws(() => nativePdfLayout(shared), /Teaching text appears above/);
});

test('Hindi unit-word openers must agree with the complete contents unit count', () => {
  const page = (pageNumber: number, rows: Array<[string, number, number]>): PdfSourcePage => ({
    pageNumber, height: 750, text: rows.map(([text]) => text).join('\n'),
    lines: rows.map(([text, size, y]) => ({ text, size, y })),
  });
  const body: Array<[string, number, number]> = Array.from({ length: 8 }, (_, i) => ['हिन्दी पाठ का विषय', 13, 350 - i * 20]);
  const pages = [
    page(1, [['इकाई', 14, 650], ['1', 24, 630], ['इकाई', 14, 550], ['2', 24, 530], ...body]),
    page(2, [['इकाई : एक', 30, 650], ['सफ़रों की जुगलबंदी', 35, 550], ...body]),
    page(3, [['इकाई : दो', 30, 650], ['उम्मीद की दुनिया', 35, 550], ...body]),
  ];
  assert.deepEqual(nativePdfLayout(pages)!.entries.map((entry) => [entry.number, entry.page]), [[1, 2], [2, 3]]);
  const missing = structuredClone(pages);
  missing[2].lines = body.map(([text, size, y]) => ({ text, size, y }));
  assert.throws(() => nativePdfLayout(missing), /numbers.*disagree/);
  const repeated = structuredClone(pages);
  repeated[2].lines[0].text = 'इकाई : एक';
  assert.throws(() => nativePdfLayout(repeated), /missing, repeated or out of order/);
});

test('diagram pages are read concurrently (at most four), keep their own page, and failures wait for in-flight reads', async () => {
  const data = await samplePdf();
  const source = (await readMultiLessonPdf(data)).map((page) => ({ ...page, hasVisuals: true }));
  let active = 0;
  let maxActive = 0;
  const llm = (fail?: number): Pick<LlmService, 'query'> => ({
    async query(messages) {
      const page = Number(/page (\d+)/.exec(JSON.stringify(messages))![1]);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 30 - page * 5));
      active--;
      if (page === fail) throw new Error('vision unavailable');
      return JSON.stringify({ description: `Diagram from page ${page}` });
    },
  });
  const pages = await describePdfVisuals(data, source, llm());
  assert(maxActive > 1 && maxActive <= 4);
  pages.forEach((page) => assert.match(page.text, new RegExp(`Diagram from page ${page.pageNumber}$`)));
  await assert.rejects(describePdfVisuals(data, source, llm(1)), /PDF page 1.*vision unavailable/);
  assert.equal(active, 0);
});

test('contents entries with dash leaders keep clean unit titles', () => {
  const page = (pageNumber: number, lines: Array<[string, number, number]>): PdfSourcePage => ({
    pageNumber, height: 750, text: lines.map(([text]) => text).join('\n'), lines: lines.map(([text, size, y]) => ({ text, size, y })),
  });
  const body: Array<[string, number, number]> = Array.from({ length: 8 }, (_, i) => ['Teaching content continues here.', 13, 500 - i * 20]);
  const pages = [
    page(1, [['Contents', 21, 631], ['1 Sound Waves-------------------------- 3', 21, 569], ['2 Lenses --------------------------------- 5', 22, 523], ['3 The World of Colours and Vision---7', 22, 477]]),
    page(2, body),
    page(3, [['Sound Waves', 38, 669], ['1', 56, 655], ...body]),
    page(4, body),
    page(5, [['Lenses', 38, 669], ['2', 56, 655], ...body]),
    page(6, body),
    page(7, [['The World of', 38, 669], ['3', 56, 655], ['Colours and Vision', 38, 637], ...body]),
    page(8, body),
  ];
  assert.deepEqual(findPdfUnitStarts(pages).map((start) => [start.page, start.title]),
    [[3, 'Sound Waves'], [5, 'Lenses'], [7, 'The World of Colours and Vision']]);
});
