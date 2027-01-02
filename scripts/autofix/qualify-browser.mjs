import assert from 'node:assert/strict';
import { preview } from 'vite';
import { checkBrowserHandoff } from './live-browser.mjs';

if (process.env.AUTOFIX_BROWSER_CONTRACT) {
  const { default: chromium } = await import('@sparticuz/chromium');
  process.env.PDF_TEST_BROWSER = await chromium.executablePath();
}
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
try {
  const origin = server.resolvedUrls.local[0].replace(/\/$/, '');
  const result = await checkBrowserHandoff(origin, process.env.VITE_SUPABASE_URL);
  if (!result.passed && process.env.AUTOFIX_BROWSER_CONTRACT === result.stage) {
    process.exitCode = 42;
    console.log(result.observation);
  } else {
    assert.equal(result.passed, true, result.observation);
    console.log(result.observation);
  }
} finally {
  await new Promise(resolve => server.httpServer.close(resolve));
}
