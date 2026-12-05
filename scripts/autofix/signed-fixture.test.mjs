import assert from 'node:assert/strict';
import test from 'node:test';
import { sandbox, signedAlert } from './signed-fixture.mjs';

test('signed loopback intake forwards the Optimize alert and propagates dispatch refusal', async t => {
  process.env.AUTOFIX_REPOSITORY = sandbox;
  process.env.AUTOFIX_DISPATCH_TOKEN = 'synthetic';
  const transport = globalThis.fetch;
  const requests = [];
  const statuses = [204, 204, 403];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).hostname === '127.0.0.1') return transport(url, options);
    assert.equal(url, 'https://api.github.com/repos/' + sandbox + '/actions/workflows/autofix.yml/dispatches');
    assert.equal(options.method, 'POST');
    requests.push(JSON.parse(options.body));
    return new Response(null, { status: statuses.shift() });
  });
  const release = 'a'.repeat(40);
  await signedAlert('163', release, async post => {
    assert.equal(await post(), 202);
    assert.equal(await post(), 202);
    assert.equal(await post(), 503);
  });
  assert.equal(requests.length, 3);
  for (const request of requests) assert.deepEqual(request, {
    ref: 'main', inputs: { issue: '163', release, signal: 'optimize', location: 'none', kind: 'Error' },
  });
});
