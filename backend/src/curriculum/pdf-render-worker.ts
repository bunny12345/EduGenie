import { execFile } from 'child_process';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

const execute = promisify(execFile);

export async function renderMaskHeavyPage(buffer: Buffer, pageNumber: number, maxDimension: number, textOnly: boolean) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'academix-render-'));
  try {
    const input = path.join(directory, 'source.pdf');
    const output = path.join(directory, 'page.png');
    await fs.writeFile(input, buffer, { mode: 0o600 });
    await execute(process.execPath, [
      ...(__filename.endsWith('.ts') ? ['-r', require.resolve('ts-node/register')] : []),
      '--max-old-space-size=256', '--expose-gc', __filename,
      input, output, String(pageNumber), String(maxDimension), String(textOnly),
    ], { timeout: 180_000, maxBuffer: 1024 * 1024 });
    return await fs.readFile(output);
  } catch (error) {
    throw new Error(`Could not safely render PDF page ${pageNumber}. ${error instanceof Error ? error.message : 'Please retry.'}`);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function render() {
  const [input, output, number, dimension, textOnly] = process.argv.slice(2);
  const pdfjs: typeof import('pdfjs-dist') = require('pdfjs-dist/legacy/build/pdf.mjs');
  const root = path.resolve(path.dirname(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')), '../..');
  const loading = pdfjs.getDocument({
    data: new Uint8Array(await fs.readFile(input)), useSystemFonts: false,
    useWasm: true, wasmUrl: `${path.join(root, 'wasm')}${path.sep}`,
    standardFontDataUrl: `${path.join(root, 'standard_fonts')}${path.sep}`,
    cMapUrl: `${path.join(root, 'cmaps')}${path.sep}`, cMapPacked: true,
  });
  try {
    const document = await loading.promise;
    const page = await document.getPage(Number(number));
    const original = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Number(dimension) / Math.max(original.width, original.height) });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const excluded = new Set(Object.entries(pdfjs.OPS).filter(([name]) =>
      name === 'constructPath' || name === 'shadingFill' || /^paint.*(?:Image|Jpeg)/.test(name)).map(([, value]) => value));
    try {
      // Each render releases its transparency masks before the next tile. Explicit GC
      // is confined to this disposable process because Skia allocations are native memory.
      for (let y = 0; y < canvas.height; y += 512) {
        for (let x = 0; x < canvas.width; x += 512) {
          const tile = createCanvas(Math.min(512, canvas.width - x), Math.min(512, canvas.height - y));
          try {
            await page.render({
              canvas: null, viewport, transform: [1, 0, 0, 1, -x, -y],
              canvasContext: tile.getContext('2d'),
              ...(textOnly === 'true' ? { operationsFilter: (index, list) => !excluded.has(list.fnArray[index]) } : {}),
            }).promise;
            // Flatten before composition; drawing the canvas directly retains its native mask buffers.
            const flattened = await loadImage(tile.toBuffer('image/png'));
            canvas.getContext('2d').drawImage(flattened, x, y);
          } finally {
            tile.width = 1;
            tile.height = 1;
          }
          global.gc?.();
        }
      }
      await fs.writeFile(output, canvas.toBuffer('image/png'), { mode: 0o600 });
    } finally {
      canvas.width = 1;
      canvas.height = 1;
      page.cleanup();
    }
  } finally {
    await loading.destroy();
  }
}

if (require.main === module) {
  render().catch((error) => {
    console.error(error instanceof Error ? error.message : 'PDF page rendering failed.');
    process.exitCode = 1;
  });
}
