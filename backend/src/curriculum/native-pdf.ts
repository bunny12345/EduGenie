import { execFile } from 'child_process';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import type { PdfSourcePage, PdfUnitStart } from './multi-lesson-pdf';
import { renderPdfPages } from './pdf-visuals';

const execute = promisify(execFile);
const nativeKey = (text: string) => text.normalize('NFC').replace(/[^\p{L}\p{M}]/gu, '');
const hindiNumbers = ['एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस'];

export function nativePdfLanguage(pages: PdfSourcePage[]): 'hin' | 'mal' | undefined {
  const text = pages.slice(0, 12).map((page) => page.text).join('');
  const letters = (text.match(/[\p{L}\p{M}]/gu) || []).length;
  const malayalam = (text.match(/[\u0d00-\u0d7f]/g) || []).length;
  const hindi = (text.match(/[\u0900-\u097f]/g) || []).length;
  if (malayalam > 100 && malayalam > letters * .35) return 'mal';
  if (hindi > 100 && hindi > letters * .35) return 'hin';
}

async function ocr(image: Buffer, language: 'hin' | 'mal' | 'eng', mode: number): Promise<string> {
  const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'academix-ocr-'));
  try {
    const file = path.join(directory, 'page.png');
    await fs.writeFile(file, image, { mode: 0o600 });
    const { stdout } = await execute('tesseract', [file, 'stdout', '-l', language, '--psm', String(mode)], {
      timeout: 120_000, maxBuffer: 2 * 1024 * 1024, env: { ...process.env, OMP_THREAD_LIMIT: '1' },
    });
    const text = stdout.trim();
    if (!text || text.includes('\ufffd')) throw new Error('OCR did not return readable native-language text.');
    return text;
  } catch (error) {
    throw new Error(`Could not read ${language === 'hin' ? 'Hindi' : language === 'mal' ? 'Malayalam' : 'English'} PDF text with OCR. ${error instanceof Error ? error.message : 'Please retry.'}`);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function headingText(imageBase64: string, page: PdfSourcePage, lines: PdfSourcePage['lines'], language: 'hin' | 'mal') {
  const image = await loadImage(Buffer.from(imageBase64, 'base64'));
  const scale = image.height / page.height;
  const top = Math.max(0, Math.floor((page.height - Math.max(...lines.map((line) => line.y + line.size))) * scale));
  const bottom = Math.min(image.height, Math.ceil((page.height - Math.min(...lines.map((line) => line.y - line.size * .35))) * scale));
  const left = Math.max(0, Math.floor(Math.min(...lines.map((line) => (line.x || 0) - 4)) * scale));
  const right = Math.min(image.width, Math.ceil(Math.max(...lines.map((line) => (line.x || 0) + (line.width || image.width / scale) + 4)) * scale));
  const canvas = createCanvas(Math.max(1, right - left) + 40, Math.max(1, bottom - top) + 40);
  try {
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, left, top, right - left, bottom - top, 20, 20, right - left, bottom - top);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const value = pixels.data[i] * .299 + pixels.data[i + 1] * .587 + pixels.data[i + 2] * .114 < 180 ? 0 : 255;
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = value;
      pixels.data[i + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    return (await ocr(canvas.toBuffer('image/png'), language, lines.length === 1 ? 7 : 6)).replace(/\s+/g, ' ').trim();
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}

function similar(left: string, right: string) {
  const a = [...nativeKey(left)];
  const b = [...nativeKey(right)];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (a[i] === b[j] ? 0 : 1)));
    row = next;
  }
  return a.length >= 8 && b.length >= 8 && row[b.length] <= Math.max(a.length, b.length) * .2;
}

// Font mappings may be damaged while page numbers and layout remain intact. Match the raw
// layout first, then independently OCR both the contents title and the actual unit opener.
export function nativePdfLayout(pages: PdfSourcePage[]) {
  const language = nativePdfLanguage(pages);
  if (!language) return;
  const contents = pages.slice(0, 12).find((page) => page.lines.filter((line) =>
    language === 'mal' ? /^\d+\s+.+\s+\d+$/.test(line.text) && line.size >= 17
      : /इक[ा]*[ई]/.test(line.text)).length >= 2);
  if (!contents) throw new Error('No reliable native-language contents page was found. No units were created.');
  const entries: Array<{ number: number; titleLines: PdfSourcePage['lines']; page: number; opener: PdfSourcePage['lines'] }> = [];
  if (language === 'mal') {
    for (const line of contents.lines) {
      const match = line.text.match(/^(\d+)\s+(.+)\s+(\d+)$/);
      if (!match || line.size < 17) continue;
      const title = nativeKey(match[2]);
      const matches: Array<{ page: number; opener: PdfSourcePage['lines'] }> = [];
      for (const page of pages.filter((item) => item.pageNumber > contents.pageNumber)) {
        const numberLine = page.lines.slice(0, 5).find((item) => item.text.trim() === match[1] && item.size >= 28);
        if (!numberLine) continue;
        const opener = page.lines.slice(0, 10).filter((item) => item.size >= 24 && /[\u0d00-\u0d7f]/.test(item.text));
        if (nativeKey(opener.map((item) => item.text).join(' ')) === title) matches.push({ page: page.pageNumber, opener });
      }
      if (matches.length !== 1) throw new Error('A Malayalam contents title could not be matched to one numbered unit opener. No units were created.');
      entries.push({ number: Number(match[1]), titleLines: [line], page: matches[0].page, opener: matches[0].opener });
      if (Number(match[3]) !== matches[0].page) throw new Error('Malayalam contents page numbers disagree with unit openers. No units were created.');
    }
  } else {
    for (const page of pages.filter((item) => item.pageNumber > contents.pageNumber)) {
      const label = page.lines.slice(0, 5).find((line) => /^इकाई\s*[:：]/.test(line.text) && line.size >= 24);
      if (!label) continue;
      const number = hindiNumbers.indexOf(label.text.replace(/^इकाई\s*[:：]\s*/, '').trim()) + 1;
      const opener = page.lines.slice(0, 6).filter((line) => line !== label && line.size >= 24 && /[\u0900-\u097f]/.test(line.text));
      if (!number || !opener.length) throw new Error('A Hindi unit number or title could not be verified. No units were created.');
      entries.push({ number, titleLines: [], page: page.pageNumber, opener });
    }
    const contentsNumbers = contents.lines.filter((line) => line.size >= 20 && /^\d+$/.test(line.text.trim()))
      .map((line) => Number(line.text)).sort((a, b) => a - b);
    if (contentsNumbers.length !== entries.length || contentsNumbers.some((number, i) => number !== i + 1)) {
      throw new Error('Hindi unit numbers in the contents disagree with the unit openers. No units were created.');
    }
  }
  if (entries.length < 2 || entries.length > 50 || entries.some((entry, i) => entry.number !== i + 1 ||
    (i > 0 && entry.page <= entries[i - 1].page))) throw new Error('Native-language units are missing, repeated or out of order. No units were created.');
  for (const entry of entries) {
    const source = pages[entry.page - 1];
    const firstY = Math.max(...entry.opener.map((line) => line.y));
    if (source.lines.some((line) => line.y > firstY && line.size < 24 && line.y < source.height * .9 && line.text.trim())) {
      throw new Error(`Teaching text appears above the unit heading on page ${entry.page}. No units were created.`);
    }
  }
  return { language, contents, entries };
}

export async function nativePdfStarts(buffer: Buffer, pages: PdfSourcePage[]): Promise<PdfUnitStart[] | undefined> {
  const layout = nativePdfLayout(pages);
  if (!layout) return;
  const { language, contents, entries } = layout;
  const targets = [contents, ...entries.map((entry) => pages[entry.page - 1])];
  const starts: PdfUnitStart[] = [];
  let contentsImage = '';
  for await (const { source, imageBase64 } of renderPdfPages(buffer, targets, 2400, true)) {
    if (source === contents) { contentsImage = imageBase64; continue; }
    const entry = entries.find((item) => item.page === source.pageNumber)!;
    let title = await headingText(imageBase64, source, entry.opener, language);
    if (!(language === 'hin' ? /[\u0900-\u097f]/ : /[\u0d00-\u0d7f]/).test(title) || title.length > 150) {
      throw new Error(`Native-language unit title on page ${source.pageNumber} could not be read.`);
    }
    if (language === 'mal') {
      const contentsTitle = await headingText(contentsImage, contents, entry.titleLines, language);
      if (!similar(title, contentsTitle)) throw new Error(`OCR titles in the contents and on page ${entry.page} disagree. No units were created.`);
      title = contentsTitle.replace(/^[\d[\]().\s]+/, '').replace(/\s+\d+[)\].\s]*$/, '').trim();
    }
    starts.push({ page: entry.page, number: entry.number, title, heading: title, kind: 'unit' });
  }
  return starts;
}

export async function nativeTeachingPages(buffer: Buffer, pages: PdfSourcePage[]) {
  const language = nativePdfLanguage(pages);
  if (!language) return pages.map((page) => ({ ...page, text: page.ocrText || page.text }));
  const text = new Map<number, string>();
  for await (const { source, imageBase64 } of renderPdfPages(buffer, pages, 2400, true)) {
    try {
      text.set(source.pageNumber, await ocr(Buffer.from(imageBase64, 'base64'), language, 3));
    } catch (error) {
      throw new Error(`PDF page ${source.pageNumber}: ${error instanceof Error ? error.message : 'Native-language OCR failed.'}`);
    }
  }
  return pages.map((page) => ({ ...page, text: text.get(page.pageNumber)! }));
}

export async function readScannedPdfText(imageBase64: string) {
  return ocr(Buffer.from(imageBase64, 'base64'), 'eng', 3);
}
