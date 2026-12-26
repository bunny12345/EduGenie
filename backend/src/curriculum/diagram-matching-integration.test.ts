import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { CurriculumService } from './curriculum.service';
import { diagramSourceRevision } from './pdf-diagrams';

test('existing pending crops are matched once and a manual decision wins a race', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'academix-diagram-matching-'));
  t.after(() => {
    for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
    fs.rmdirSync(dir);
  });
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([200, 200]);
  page.drawText('Circle angles', { font, x: 10, y: 180 });
  page.drawCircle({ x: 100, y: 90, size: 40 });
  const bytes = Buffer.from(await pdf.save());
  const pdfFile = path.join(dir, 'source.pdf');
  const cropFile = path.join(dir, 'crop.png');
  fs.writeFileSync(pdfFile, bytes);
  fs.writeFileSync(cropFile, createCanvas(50, 50).toBuffer('image/png'));
  const source = {
    id: randomUUID(), source_kind: 'unit_document', source_revision: diagramSourceRevision(bytes),
    file_url: '/owner-curriculum/source.pdf', status: 'completed', curriculum_syllabus: 'test',
  };
  const row: Record<string, unknown> = {
    id: randomUUID(), source_record_id: source.id, status: 'pending', reviewed_at: null,
    page_number: 1, bounds: { left: 100, top: 100, right: 800, bottom: 800 },
    description: 'Circle', file_url: '/curriculum-diagrams/crop.png',
  };
  const db = {
    client: {
      from(table: string) {
        const conditions: Array<[string, unknown]> = [];
        let changes: Record<string, unknown> | undefined;
        const query = {
          select() { return query; },
          order() { return query; },
          limit() { return query; },
          range() { return query; },
          eq(key: string, value: unknown) { conditions.push([key, value]); return query; },
          is(key: string, value: unknown) { conditions.push([key, value]); return query; },
          update(value: Record<string, unknown>) { changes = value; return query; },
          then(resolve: (result: { data: Record<string, unknown>[]; error: null }) => void) {
            const candidates: Record<string, unknown>[] = table === 'curriculum_diagrams' ? [row] : [source];
            const found = candidates.filter((candidate) => conditions.every(([key, value]) => candidate[key] === value));
            if (changes) found.forEach((candidate) => Object.assign(candidate, changes));
            resolve({ data: found, error: null });
          },
        };
        return query;
      },
    },
  };
  let calls = 0;
  let decision = 'match';
  const llm = { query: async () => {
    calls++;
    if (decision === 'race' && calls === 2) {
      row.status = 'rejected';
      row.reviewed_at = 'manual-review';
    }
    return JSON.stringify({
      option: decision === 'uncertain' ? 0 : 1, educational_diagram: true, complete: true,
      unambiguous: true, contains_answer: false,
    });
  } };
  const service: CurriculumService = Object.create(CurriculumService.prototype);
  Object.defineProperties(service, {
    db: { value: db }, llm: { value: llm },
    localCurriculumFile: { value: () => pdfFile },
    diagramFile: { value: () => cropFile },
    diagramMatchStateFile: { value: (id: string) => path.join(dir, `${id}.json`) },
    diagramMatchOptions: { value: async () => ({
      options: new Map([[0, [{ id: 'one', label: 'Angles', context: 'Circle angles' }]]]),
      links: new Map([['one', { lesson_id: 'lesson', concept_title: 'Angles', bank_item_id: null }]]),
    }) },
  });
  const target = { column: 'curriculum_syllabus' as const, value: 'test' };
  const run = () => service['matchDiagramSource'](target, source);
  await run();
  assert.equal(row.status, 'approved');
  assert.equal(row.concept_title, 'Angles');
  assert.equal(calls, 2);

  row.status = 'pending'; row.reviewed_at = null; row.id = randomUUID();
  calls = 0; decision = 'uncertain';
  await run();
  await run();
  assert.equal(row.status, 'pending');
  assert.equal(calls, 1, 'uncertain crops are not repeatedly sent to the model');

  row.id = randomUUID(); calls = 0; decision = 'race';
  await run();
  assert.equal(row.status, 'rejected');
  assert.equal(row.reviewed_at, 'manual-review');

  row.id = randomUUID(); row.status = 'pending'; row.reviewed_at = null;
  fs.writeFileSync(pdfFile, Buffer.from('changed'));
  calls = 0;
  await assert.rejects(run(), /source PDF changed/);
  assert.equal(calls, 0);
});
