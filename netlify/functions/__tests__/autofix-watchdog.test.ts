import { afterEach, describe, expect, it, vi } from 'vitest';
import watchdog, { heartbeatMissing, stalled } from '../autofix-watchdog.js';

describe('auto-fix watchdog timing', () => {
  const now = Date.parse('2026-12-02T18:00:00Z');
  it('flags a stale heartbeat even when no incidents have arrived', () => {
    expect(heartbeatMissing('2026-12-02T14:59:00Z', now)).toBe(true);
    expect(heartbeatMissing('2026-12-02T17:05:00Z', now)).toBe(false);
  });
  it('flags a queued or in-flight repair after three hours', () => {
    expect(stalled({ created_at: '2026-12-02T15:00:00Z' }, now)).toBe(true);
    expect(stalled({ created_at: '2026-12-02T15:01:00Z' }, now)).toBe(false);
  });
});

const markers = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@upstash/redis', () => ({ Redis: class {
  get(key: string) { return markers.get(key); }
  del(key: string) { return markers.delete(key); }
  set(key: string, value: unknown) {
    if (markers.has(key)) return null;
    markers.set(key, value);
    return 'OK';
  }
} }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); markers.clear(); });

it('sends one alert per stalled heartbeat and stuck run across repeated checks', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T18:00:00Z'));
  for (const [key, value] of Object.entries({
    AUTOFIX_ENABLED: 'true', AUTOFIX_REPOSITORY: 'owner/repo', AUTOFIX_DISPATCH_TOKEN: 'fixture',
    AUTOFIX_TELEGRAM_TOKEN: 'fixture', AUTOFIX_TELEGRAM_CHAT: 'fixture',
    UPSTASH_REDIS_REST_URL: 'https://example.test', UPSTASH_REDIS_REST_TOKEN: 'fixture',
  })) vi.stubEnv(key, value);
  const telegram = vi.fn(() => Response.json({ ok: true }));
  const oldRun = { id: 42, created_at: '2026-12-02T14:00:00Z', updated_at: '2026-12-02T14:00:00Z' };
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url.includes('api.telegram.org')) return telegram();
    return Response.json({ workflow_runs: /status=success|status=in_progress/.test(url) ? [oldRun] : [] });
  }));
  await watchdog();
  await watchdog();
  expect(telegram).toHaveBeenCalledTimes(2);
});
