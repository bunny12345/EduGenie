export const CURRICULUM_PDF_MAX_BYTES = 100 * 1024 * 1024;

export function validateCurriculumPdf(file) {
  if (!file || !/\.pdf$/i.test(file.name) || !file.size || file.size > CURRICULUM_PDF_MAX_BYTES) {
    throw new Error('Choose a PDF no larger than 100 MB.');
  }
}

export async function readCurriculumPdfStream(response) {
  if (!response.ok) {
    let busy = false;
    if (response.status === 503 && (response.headers.get('content-type') || '').includes('application/json')) {
      try {
        const body = await response.json();
        busy = body?.message === 'Another PDF is being processed. Please retry after it finishes.';
      } catch {
        console.warn('Could not read the PDF service error response.');
      }
    }
    const error = new Error(busy
      ? 'Another PDF is still being processed. Wait for it to finish, then refresh the curriculum before retrying.'
      : `PDF request failed (${response.status}). Refresh the curriculum before retrying.`);
    error.curriculumStatusUnknown = response.status >= 500 && !busy;
    throw error;
  }
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/x-ndjson') || !response.body?.getReader) {
    throw new Error('PDF processing is unavailable. Check the backend deployment before retrying.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let ended = false;
  try {
    while (true) {
      let chunk;
      try { chunk = await reader.read(); }
      catch (failure) {
        const error = new Error('The PDF processing connection was interrupted. Refresh the curriculum and check whether the units were published before retrying.');
        error.curriculumStatusUnknown = true;
        error.cause = failure;
        throw error;
      }
      const { value, done } = chunk;
      ended = done;
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, boundary).trim();
        buffer = buffer.slice(boundary + 1);
        if (!line) continue;
        if (line.length > 256 * 1024) throw new Error('PDF processing returned an oversized response.');
        const frame = JSON.parse(line);
        if (frame.type === 'error') {
          const error = new Error(frame.error || 'PDF processing failed.');
          error.curriculumStatusUnknown = false;
          throw error;
        }
        if (frame.type === 'done' && typeof frame.result?.success === 'boolean') return frame.result;
        throw new Error('PDF processing returned an invalid response.');
      }
      if (buffer.length > 256 * 1024) throw new Error('PDF processing returned an oversized response.');
      if (done) {
        const error = new Error('PDF processing was interrupted. Refresh the curriculum and check document status before retrying.');
        error.curriculumStatusUnknown = true;
        throw error;
      }
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => console.warn('PDF response stream could not be cancelled.'));
    reader.releaseLock();
  }
}
