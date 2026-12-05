import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useConsentStore } from '@/lib/stores/consentStore';
import { startFunnelAttempt } from '@/services/productAnalytics';
import capture from '../../netlify/functions/product-analytics';

vi.mock('../../netlify/lib/deploy-context.json', () => ({
  default: { context: 'deploy-preview', commit: 'abcdef0123456789abcdef0123456789abcdef01' },
}));

beforeEach(() => {
  vi.stubEnv('VITE_DEPLOY_CONTEXT', 'deploy-preview');
  vi.stubEnv('VITE_POSTHOG_PREVIEW_ENABLED', 'true');
  vi.stubEnv('POSTHOG_PREVIEW_ENABLED', 'true');
  vi.stubEnv('POSTHOG_PREVIEW_PROJECT_KEY', 'phc_local_stub');
  vi.stubEnv('POSTHOG_PREVIEW_REGION', 'eu');
  useConsentStore.getState().acceptAll();
});

afterEach(() => {
  useConsentStore.getState().rejectAll();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('sends only the allowlisted capture envelope, once per terminal result', async () => {
  const outgoing: { url: string; init: Parameters<typeof fetch>[1] }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: Parameters<typeof fetch>[1]) => {
    if (url.startsWith('/')) {
      expect(init.credentials).toBe('same-origin');
      const request = new Request('https://preview.example.test' + url, init);
      Object.defineProperty(request, 'headers', { value: new Headers({
        ...init.headers,
        'sec-fetch-site': 'same-origin',
        'x-forwarded-for': '192.0.2.123',
        cookie: 'session=synthetic-token',
        referer: 'https://example.test/private',
      }) });
      return capture(request);
    }
    outgoing.push({ url, init });
    return new Response('{"status":1}');
  }));

  const imported = startFunnelAttempt('cv_import_finished', 'ar-SA', 'new');
  const synthetic = { email: 'qa-candidate@example.invalid', text: 'ليان المرشحة الاصطناعية', error: 'provider raw error' };
  imported();
  imported('import_failed');
  startFunnelAttempt('optimize_finished', 'ar')('no_verified_edits');
  startFunnelAttempt('optimize_finished', 'ar')();
  startFunnelAttempt('pdf_export_finished', 'ar')();

  await vi.waitFor(() => expect(outgoing).toHaveLength(4));
  const observed = outgoing.map(({ url, init }) => {
    expect(url).toBe('https://eu.i.posthog.com/i/v0/e/');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init.redirect).toBe('error');
    return JSON.parse(String(init.body));
  });
  const id = observed[0].distinct_id;
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(observed).toEqual([
    ['cv_import_finished', 'success', undefined],
    ['optimize_finished', 'failure', 'no_verified_edits'],
    ['optimize_finished', 'success', undefined],
    ['pdf_export_finished', 'success', undefined],
  ].map(([event, outcome, errorCode]) => ({
    api_key: 'phc_local_stub',
    distinct_id: id,
    event,
    properties: {
      outcome, locale: 'ar', duration_ms: expect.any(Number),
      release: 'abcdef0123456789abcdef0123456789abcdef01',
      ...(errorCode ? { error_code: errorCode } : {}),
      $process_person_profile: false, $geoip_disable: true,
    },
  })));
  for (const marker of [...Object.values(synthetic), '192.0.2.123', 'synthetic-token', 'example.test/private']) {
    expect(JSON.stringify(outgoing)).not.toContain(marker);
  }

  const tamperedRequest = new Request('https://preview.example.test/.netlify/functions/product-analytics', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ event: 'cv_import_finished', flow_id: id, outcome: 'failure', locale: 'ar',
      duration_ms: 1, error_code: synthetic.error, raw: synthetic }),
  });
  Object.defineProperty(tamperedRequest, 'headers', { value: new Headers({
    'content-type': 'application/json', 'sec-fetch-site': 'same-origin',
  }) });
  const tampered = await capture(tamperedRequest);
  expect(tampered.status).toBe(400);
  expect(outgoing).toHaveLength(4);
});

it('does not send with tracking disabled, absent consent, or revoked consent', () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  vi.stubEnv('VITE_POSTHOG_PREVIEW_ENABLED', 'false');
  startFunnelAttempt('optimize_finished', 'ar')();
  vi.stubEnv('VITE_POSTHOG_PREVIEW_ENABLED', 'true');
  const finish = startFunnelAttempt('optimize_finished', 'ar');
  useConsentStore.getState().rejectAll();
  startFunnelAttempt('optimize_finished', 'ar')();
  useConsentStore.getState().acceptAll();
  finish();
  expect(fetcher).not.toHaveBeenCalled();
});


it('blocks production, disabled forwarding, and privacy signals at the relay', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const request = (headers: ConstructorParameters<typeof Headers>[0] = {}) => {
    const request = new Request('https://preview.example.test/.netlify/functions/product-analytics', { method: 'POST' });
    Object.defineProperty(request, 'headers', { value: new Headers(headers) });
    return request;
  };

  vi.stubEnv('CONTEXT', 'production');
  expect((await capture(request())).status).toBe(404);
  vi.stubEnv('CONTEXT', 'deploy-preview');
  vi.stubEnv('POSTHOG_PREVIEW_ENABLED', 'false');
  expect((await capture(request())).status).toBe(404);
  vi.stubEnv('POSTHOG_PREVIEW_ENABLED', 'true');
  expect((await capture(request({ 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
  expect((await capture(request({ 'sec-fetch-site': 'same-origin', 'sec-gpc': '1' }))).status).toBe(204);
  expect(fetcher).not.toHaveBeenCalled();
});

it('rotates an expired flow without dropping a terminal result', async () => {
  const fetcher = vi.fn(async (_url: string, _init: Parameters<typeof fetch>[1]) => new Response());
  vi.stubGlobal('fetch', fetcher);
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  try {
    startFunnelAttempt('cv_import_finished', 'ar', 'new')();
    const late = startFunnelAttempt('optimize_finished', 'ar');
    clock.mockReturnValue(30 * 60 * 1000);
    late();
    startFunnelAttempt('optimize_finished', 'ar')();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    const ids = fetcher.mock.calls.map(([, init]) => JSON.parse(String(init.body)).flow_id);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[1]).toBe(ids[2]);
  } finally {
    clock.mockRestore();
  }
});

it('leaves the browser relay off even if the preview flag reaches production', () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  vi.stubEnv('VITE_DEPLOY_CONTEXT', 'production');
  startFunnelAttempt('cv_import_finished', 'ar', 'new')();
  expect(fetcher).not.toHaveBeenCalled();
});

it('serializes delivery within a flow and drops queued events after consent is revoked', async () => {
  let settleImport: (response: Response) => void;
  const fetcher = vi.fn()
    .mockImplementationOnce(() => new Promise<Response>(resolve => { settleImport = resolve; }))
    .mockResolvedValue(new Response());
  vi.stubGlobal('fetch', fetcher);

  startFunnelAttempt('cv_import_finished', 'ar', 'new')();
  startFunnelAttempt('optimize_finished', 'ar')();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalled());
  expect(fetcher).toHaveBeenCalledTimes(1);

  settleImport(new Response(null, { status: 502 }));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetcher.mock.calls[1][1].body).event).toBe('optimize_finished');

  let settleOptimize: (response: Response) => void;
  fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { settleOptimize = resolve; }));
  startFunnelAttempt('optimize_finished', 'ar')();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  startFunnelAttempt('pdf_export_finished', 'ar')();
  useConsentStore.getState().rejectAll();
  settleOptimize(new Response());
  await Promise.resolve();
  await Promise.resolve();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('allows a slow capture to finish and reports exhausted upstream deadlines separately', async () => {
  vi.useFakeTimers();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(delay => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Synthetic deadline', 'TimeoutError')), delay);
    return controller.signal;
  });
  let upstreamDelay = 3500;
  const fetcher = vi.fn((_url: string, init: Parameters<typeof fetch>[1]) => new Promise<Response>((resolve, reject) => {
    const response = setTimeout(() => resolve(new Response('1')), upstreamDelay);
    init.signal.addEventListener('abort', () => {
      clearTimeout(response);
      reject(init.signal.reason);
    }, { once: true });
  }));
  vi.stubGlobal('fetch', fetcher);
  const request = () => {
    const request = new Request('https://preview.example.test/.netlify/functions/product-analytics', {
      method: 'POST',
      body: JSON.stringify({ event: 'cv_import_finished', flow_id: crypto.randomUUID(),
        outcome: 'success', locale: 'ar', duration_ms: 10 }),
    });
    Object.defineProperty(request, 'headers', { value: new Headers({
      'content-type': 'application/json', 'sec-fetch-site': 'same-origin',
    }) });
    return request;
  };
  try {
    const slow = capture(request());
    await vi.advanceTimersByTimeAsync(3500);
    expect((await slow).status).toBe(204);

    upstreamDelay = 10000;
    const expired = capture(request());
    await vi.advanceTimersByTimeAsync(8000);
    expect((await expired).status).toBe(504);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    timeout.mockRestore();
    vi.useRealTimers();
  }
});
