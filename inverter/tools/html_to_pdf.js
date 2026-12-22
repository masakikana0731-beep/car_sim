// Render an HTML page to A4 PDF with the pre-installed Playwright Chromium.
// usage: node tools/html_to_pdf.js <in.html> <out.pdf> [#hash] [scale]
// A page without its own <html> skeleton (an artifact source such as docs/design_guide.html) is wrapped first.
const fs = require('fs'), os = require('os'), path = require('path');
const { chromium } = require('playwright');
(async () => {
  const [srcArg, dstArg, hash = '', scaleArg = '1'] = process.argv.slice(2);
  let src = path.resolve(srcArg); const dst = path.resolve(dstArg);
  const html = fs.readFileSync(src, 'utf8');
  if (!/<html[\s>]/i.test(html)) {
    const tmp = path.join(os.tmpdir(), 'wrapped_' + path.basename(src));
    fs.writeFileSync(tmp, '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<style>:root{color-scheme:light}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style></head><body>' + html + '</body></html>');
    src = tmp;
  }
  const browser = await chromium.launch(); const page = await browser.newPage();
  await page.goto('file://' + src + hash, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(800);
  await page.pdf({ path: dst, format: 'A4', printBackground: true, preferCSSPageSize: true, scale: Number(scaleArg) || 1 });
  await browser.close(); console.log('wrote', dst);
})();
