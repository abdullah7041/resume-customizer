// @vitest-environment node
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { generateTextPdf } from '../text-pdf.js';
const { getDocument, OPS } = await import(new URL('../../../node_modules/pdfjs-dist/legacy/build/pdf.mjs', import.meta.url).href);
it('preserves selectable resume text', async () => {
  const lines = ['Synthetic analyst SQL 2026', 'Prepared weekly reports'];
  const font = readFileSync(new URL('../../assets/fonts/DejaVuSans.ttf', import.meta.url));
  let problem = 'ok';
  let data;
  try {
    data = new Uint8Array(generateTextPdf(lines.map(text => ({ kind: 'body', runs: [{ text }] })), font));
  } catch { problem = 'pdf_export_failed'; }
  if (data) {
    try {
      const doc = await getDocument({ data, useSystemFonts: false }).promise;
      const words = [];
      let image = false;
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        words.push(...(await page.getTextContent()).items.map(item => item.str || ''));
        image ||= (await page.getOperatorList()).fnArray.some(op =>
          [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].includes(op));
      }
      await doc.destroy();
      const actual = words.join('').replace(/\s/g, '');
      if (!actual) problem = image ? 'pdf_raster_only' : 'pdf_blank';
      else if (actual !== lines.join('').replace(/\s/g, '')) problem = 'pdf_text_mismatch';
    } catch { problem = 'pdf_corrupt'; }
  }
  expect(problem, problem).toBe('ok');
});
