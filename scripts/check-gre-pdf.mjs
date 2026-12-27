import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pageText } from '../client/src/gre/importer/pdf.ts';
import { scanMixedPdf } from '../client/src/gre/importer/mixed.ts';

const supplied = process.argv[2];
const file = supplied ?? new URL('../output/pdf/gre-mixed-sample.pdf', import.meta.url);
const packageRoot = new URL('./', import.meta.resolve('pdfjs-dist/package.json'));
// PDF.js checks for a trailing "/" even when its Node loader reads a Windows path.
const resourceDirectory = (name) => fileURLToPath(new URL(name, packageRoot)).replaceAll('\\', '/');
const task = getDocument({
  data: new Uint8Array(await readFile(file)),
  cMapUrl: resourceDirectory('cmaps/'), cMapPacked: true,
  standardFontDataUrl: resourceDirectory('standard_fonts/'),
  isEvalSupported: false,
});
try {
  const pdf = await task.promise;
  async function* pages() {
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      try { yield { page: number, items: await pageText(page) }; }
      finally { page.cleanup(); }
    }
  }
  const result = await scanMixedPdf(pages());
  const matched = result.questions.filter((item) => item.answer);
  console.log(JSON.stringify({
    pages: pdf.numPages, questions: result.questions.length, matched: matched.length,
    materials: result.materials.length, multiBlank: result.questions.filter((item) => item.blanks).length,
    duplicateQuestions: result.duplicateQuestions, skipped: result.skipped.length,
  }, null, 2));
  if (!supplied) {
    assert.equal(pdf.numPages, 9);
    assert.equal(result.questions.length, 14);
    assert.equal(result.materials.length, 4);
    assert.deepEqual(result.questions.map((item) => item.answer?.labels.join('')),
      ['E','B','E','C','A','A','AF','BF','BE','BE','DE','BC','EF','CD']);
  }
} finally {
  await task.destroy();
}
