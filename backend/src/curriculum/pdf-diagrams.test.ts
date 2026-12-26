import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { cropPdfDiagram, diagramSourceRevision, extractPdfDiagramCandidates, readDiagramRegions } from './pdf-diagrams';
import { readMultiLessonPdf } from './multi-lesson-pdf';

test('diagram detection crops each candidate and retains its PDF page and region', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([200, 200]).drawText('A page of text', { font, x: 10, y: 180, size: 10 });
  const page = pdf.addPage([200, 200]);
  page.drawRectangle({ x: 20, y: 120, width: 40, height: 40, color: rgb(1, 0, 0) });
  page.drawRectangle({ x: 120, y: 20, width: 40, height: 40, color: rgb(0, 0, 1) });
  const buffer = Buffer.from(await pdf.save());
  const pages = await readMultiLessonPdf(buffer);
  let calls = 0;
  const candidates = [];
  for await (const candidate of extractPdfDiagramCandidates(buffer, pages, {
    query: async (messages, options) => {
      calls++;
      assert(Array.isArray(messages));
      assert.match(messages[1].content, /page 2/);
      assert(options?.imageBase64List?.[0]);
      return JSON.stringify({ diagrams: [
        { left: 100, top: 200, right: 300, bottom: 400, description: 'Red square' },
        { left: 600, top: 700, right: 800, bottom: 900, description: 'Blue square' },
      ] });
    },
  })) candidates.push(candidate);

  assert.equal(calls, 1);
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].pageNumber, 2);
  assert.equal(candidates[0].sourceRevision, diagramSourceRevision(buffer));
  assert.notEqual(candidates[0].sourceRevision, diagramSourceRevision(Buffer.from('different source')));
  assert.deepEqual(candidates[0].bounds, { left: 100, top: 200, right: 300, bottom: 400 });
  assert.equal(candidates[1].description, 'Blue square');
  const image = await loadImage(candidates[0].image);
  assert.equal(image.width, 320);
  assert.equal(image.height, 320);
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const [red, green, blue] = context.getImageData(160, 160, 1, 1).data;
  assert(red > 240 && green < 20 && blue < 20, 'the first crop contains the red diagram');
  const correctedBounds = { left: 600, top: 700, right: 800, bottom: 900 };
  await assert.rejects(cropPdfDiagram(buffer, pages[1], correctedBounds, 'old-revision'), /source PDF changed/);
  const corrected = await cropPdfDiagram(buffer, pages[1], correctedBounds, candidates[0].sourceRevision);
  const correctedImage = await loadImage(corrected);
  context.drawImage(correctedImage, 0, 0);
  const [correctedRed, , correctedBlue] = context.getImageData(160, 160, 1, 1).data;
  assert(correctedBlue > 240 && correctedRed < 20, 'corrected bounds select the blue diagram');
});

test('invalid or out-of-page regions are rejected instead of being silently cropped', () => {
  assert.deepEqual(readDiagramRegions({ diagrams: [] }), []);
  for (const region of [
    { left: -1, top: 0, right: 10, bottom: 10, description: 'A' },
    { left: 0, top: 0, right: 1001, bottom: 10, description: 'A' },
    { left: 10, top: 0, right: 10, bottom: 10, description: 'A' },
    { left: 0, top: 0, right: 10, bottom: 10, description: '' },
  ]) assert.throws(() => readDiagramRegions({ diagrams: [region] }), /invalid region/);
  assert.throws(() => readDiagramRegions({}), /invalid region list/);
});

test('diagram detection reports the source page when vision fails', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage();
  page.drawText('A mathematical diagram', { font, x: 10, y: 100 });
  page.drawRectangle({ x: 10, y: 10, width: 20, height: 20 });
  const buffer = Buffer.from(await pdf.save());
  const pages = await readMultiLessonPdf(buffer);
  const run = async () => {
    for await (const _candidate of extractPdfDiagramCandidates(buffer, pages, {
      query: async () => '{"diagrams":[{"left":0}]}',
    })) {
      assert.fail('Invalid regions must not produce candidates');
    }
  };
  await assert.rejects(run(), /Could not identify diagrams on PDF page 1/);
});
