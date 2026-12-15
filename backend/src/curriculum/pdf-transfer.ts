import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { Request, Response } from 'express';
import { createWriteStream } from 'fs';
import { mkdtemp, open, rm } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';

export const PDF_MAX_BYTES = 100 * 1024 * 1024;

export async function receivePdf(request: Request, processFile: (filePath: string) => Promise<unknown>) {
  if (!request.is('application/pdf')) throw new BadRequestException('Upload a PDF file.');
  const declared = Number(request.headers['content-length']);
  if (declared > PDF_MAX_BYTES) throw new PayloadTooLargeException('Choose a PDF no larger than 100 MB.');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'academix-pdf-'));
  const filePath = path.join(directory, 'source.pdf');
  let bytes = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      callback(bytes > PDF_MAX_BYTES ? new PayloadTooLargeException('Choose a PDF no larger than 100 MB.') : null, chunk);
    },
  });
  try {
    await pipeline(request, limit, createWriteStream(filePath, { mode: 0o600 }));
    const file = await open(filePath, 'r');
    try {
      const header = Buffer.alloc(5);
      await file.read(header, 0, 5, 0);
      if (!header.equals(Buffer.from('%PDF-'))) throw new BadRequestException('The selected file is not a valid PDF.');
    } finally {
      await file.close();
    }
    return await processFile(filePath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Keep long PDF/vision work alive through the proxy without increasing global timeouts.
export async function streamPdfOperation(response: Response, operation: () => Promise<unknown>) {
  response.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store, no-transform');
  response.flushHeaders();
  const heartbeat = setInterval(() => {
    if (!response.destroyed && !response.writableEnded && !response.writableNeedDrain) response.write('\n');
  }, 5_000);
  try {
    const result = await operation();
    if (!response.destroyed) response.end(JSON.stringify({ type: 'done', result }) + '\n');
  } catch (error) {
    console.warn('Curriculum PDF operation failed', error instanceof Error ? error.message : 'Unknown processing error');
    if (!response.destroyed) response.end(JSON.stringify({
      type: 'error', error: error instanceof Error ? error.message : 'PDF processing failed. Please retry.',
    }) + '\n');
  } finally {
    clearInterval(heartbeat);
  }
}
