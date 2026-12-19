import { TextDecoder, TextEncoder } from 'util';
import { CURRICULUM_PDF_MAX_BYTES, readCurriculumPdfStream, validateCurriculumPdf } from './curriculumPdfStream';

beforeAll(() => { global.TextDecoder = TextDecoder; });

function response(lines) {
  const encode = new TextEncoder();
  const reader = {
    read: jest.fn(), cancel: jest.fn().mockResolvedValue(), releaseLock: jest.fn()
  };
  lines.forEach((text) => reader.read.mockResolvedValueOnce({ value: encode.encode(text), done: false }));
  reader.read.mockResolvedValue({ done: true });
  return { ok: true, headers: new Headers({ 'content-type': 'application/x-ndjson' }), body: { getReader: () => reader } };
}

test('exactly 100 MiB is accepted; empty, oversized and non-PDF files are rejected', () => {
  expect(() => validateCurriculumPdf({ name: 'book.pdf', size: CURRICULUM_PDF_MAX_BYTES })).not.toThrow();
  for (const file of [{ name: 'book.pdf', size: CURRICULUM_PDF_MAX_BYTES + 1 }, { name: 'empty.pdf', size: 0 }, { name: 'book.txt', size: 10 }]) {
    expect(() => validateCurriculumPdf(file)).toThrow('100 MB');
  }
});

test('processing stream accepts fragmented results and ignores heartbeat lines', async () => {
  const result = await readCurriculumPdfStream(response(['\n\n{"type":"do', 'ne","result":{"success":true,"previewId":"preview"}}\n']));
  expect(result).toEqual({ success: true, previewId: 'preview' });
});

test('processing errors, incomplete streams and HTML responses never look successful', async () => {
  await expect(readCurriculumPdfStream(response(['{"type":"error","error":"Image indexing failed"}\n']))).rejects.toThrow('Image indexing failed');
  await expect(readCurriculumPdfStream(response(['\n']))).rejects.toThrow('interrupted');
  await expect(readCurriculumPdfStream({ ok: true, headers: new Headers({ 'content-type': 'text/html' }) })).rejects.toThrow('backend deployment');
});

test('a network failure during the response reports an uncertain outcome and releases the reader', async () => {
  const failure = new TypeError('network error');
  const reader = {
    read: jest.fn().mockRejectedValue(failure), cancel: jest.fn().mockResolvedValue(), releaseLock: jest.fn(),
  };
  await expect(readCurriculumPdfStream({
    ok: true, headers: new Headers({ 'content-type': 'application/x-ndjson' }), body: { getReader: () => reader },
  })).rejects.toMatchObject({ curriculumStatusUnknown: true, cause: failure });
  expect(reader.cancel).toHaveBeenCalledTimes(1);
  expect(reader.releaseLock).toHaveBeenCalledTimes(1);
});

test('a busy PDF server explains that an earlier operation may still be running', async () => {
  await expect(readCurriculumPdfStream({
    ok: false, status: 503, headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({ message: 'Another PDF is being processed. Please retry after it finishes.' }),
  })).rejects.toThrow(
    'Another PDF is still being processed. Wait for it to finish, then refresh the curriculum before retrying.'
  );
  await expect(readCurriculumPdfStream({
    ok: false, status: 503, headers: new Headers({ 'content-type': 'text/html' }),
  })).rejects.toMatchObject({ curriculumStatusUnknown: true });
});
