import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist';
import type { Box } from '../../../../shared/gre-bank.ts';
import type { PdfText } from './extract.ts';

type PdfModule = typeof import('pdfjs-dist');

interface OpenPdfOptions {
  signal?: AbortSignal;
  fingerprint?: boolean;
}

interface OpenedPdf {
  document: PDFDocumentProxy;
  digest: string | null;
  close: () => void;
}

const vendor = '/vendor/pdfjs/';
export const PDF_LIMIT = 100 * 1024 ** 2;
let pdfModule: Promise<PdfModule> | undefined;

async function library() {
  const source = `${vendor}build/pdf.mjs`;
  pdfModule ??= (import(/* @vite-ignore */ source) as Promise<PdfModule>).then((module) => {
    module.GlobalWorkerOptions.workerSrc = `${vendor}build/pdf.worker.mjs`;
    return module;
  }).catch(() => {
    pdfModule = undefined;
    throw new Error('PDF 组件未安装。请在项目目录执行 npm install，再刷新页面。');
  });
  return pdfModule;
}

export function openPdf(file: Blob, options: OpenPdfOptions & { fingerprint: true }): Promise<OpenedPdf & { digest: string }>;
export function openPdf(file: Blob, options?: OpenPdfOptions): Promise<OpenedPdf>;
export async function openPdf(file: Blob, { signal, fingerprint = false }: OpenPdfOptions = {}): Promise<OpenedPdf> {
  if (!file || file.size < 5 || file.size > PDF_LIMIT) throw new Error('请选择 100 MB 以内的 PDF。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw new Error('所选文件不是有效的 PDF。');
  signal?.throwIfAborted();
  const pdfjs = await library();
  const digest = fingerprint ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('') : null;
  signal?.throwIfAborted();
  const task = pdfjs.getDocument({ data: bytes, cMapUrl: `${vendor}cmaps/`, cMapPacked: true,
    standardFontDataUrl: `${vendor}standard_fonts/`, wasmUrl: `${vendor}wasm/`, isEvalSupported: false, maxImageSize: 32_000_000 });
  const close = () => { void task.destroy().catch(() => {}); };
  signal?.addEventListener('abort', close, { once: true });
  try {
    const document = await task.promise;
    if (document.numPages > 3000) throw new Error('PDF 页数超过 3000，请分册导入。');
    return { document, digest, close: () => { signal?.removeEventListener('abort', close); close(); } };
  } catch (error) {
    signal?.removeEventListener('abort', close);
    close();
    if (error instanceof Error && error.name === 'PasswordException') throw new Error('PDF 已加密，请选择可直接打开的副本。');
    throw error;
  }
}

async function paint(page: PDFPageProxy, canvas: HTMLCanvasElement, viewport: PageViewport, transform: number[] | undefined, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const task = page.render({ canvas, viewport, transform, background: 'white', annotationMode: 0 });
  const cancel = () => task.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try { await task.promise; } finally { signal?.removeEventListener('abort', cancel); }
}

export async function paintPage(page: PDFPageProxy, canvas: HTMLCanvasElement, width: number, signal?: AbortSignal) {
  const basic = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(2, width / basic.width, 2800 / basic.height) });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await paint(page, canvas, viewport, undefined, signal);
}

export async function paintCrop(page: PDFPageProxy, box: Box, canvas: HTMLCanvasElement, signal?: AbortSignal, maxSide = 2300) {
  const [x, y, width, height] = box;
  const basic = page.getViewport({ scale: 1 });
  const longest = Math.max(basic.width * width, basic.height * height);
  const viewport = page.getViewport({ scale: Math.min(2.35, maxSide / longest) });
  canvas.width = Math.max(1, Math.ceil(width * viewport.width));
  canvas.height = Math.max(1, Math.ceil(height * viewport.height));
  await paint(page, canvas, viewport, [1, 0, 0, 1, -x * viewport.width, -y * viewport.height], signal);
}

export async function cropPage(page: PDFPageProxy, box: Box, signal?: AbortSignal) {
  const canvas = document.createElement('canvas');
  try {
    await paintCrop(page, box, canvas, signal);
    signal?.throwIfAborted();
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('无法生成 PDF 裁图。')), 'image/png'));
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function pageText(page: PDFPageProxy): Promise<PdfText[]> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  return content.items.flatMap((item) => {
    if (!('str' in item) || !item.str?.trim() || !item.transform) return [];
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const height = item.height || 9;
    return [{ text: item.str.trim(), x: x / viewport.width, y: Math.max(0, y - height) / viewport.height,
      width: item.width / viewport.width, height: height / viewport.height }];
  });
}
