import { createHash } from 'node:crypto';
import type { HandlerContext, HandlerEvent, HandlerResponse } from '@netlify/functions';
import { beforeEach, expect, it, vi } from 'vitest';
import { handler } from '../ai-match.js';

const mocks = vi.hoisted(() => ({
  provider: vi.fn(), receipt: vi.fn(), rpc: vi.fn(), check: vi.fn(), consume: vi.fn(), capture: vi.fn(),
}));
vi.mock('../../lib/gemini-client.js', () => ({ processMatchOnly: mocks.provider }));
vi.mock('../../lib/rate-limiter.js', () => ({ withRateLimit: (_: string, fn: unknown) => fn }));
vi.mock('../../lib/sentry.js', () => ({ initSentry: vi.fn(), captureError: mocks.capture, summarizeErrorForLog: () => ({}) }));
vi.mock('../../lib/credit-manager.js', () => ({ checkCredits: mocks.check, consumeCredits: mocks.consume, isEmailVerified: () => true }));
vi.mock('../../lib/strategic-reality-check.js', () => ({ buildStrategicRealityCheckSummary: () => null }));
vi.mock('../../lib/supabase-client.js', () => ({
  getSupabaseClient: () => {
    const query = { select: () => query, eq: () => query, maybeSingle: mocks.receipt };
    return { auth: { getUser: () => ({ data: { user: { id: 'owner', email: 'owner@example.test' } } }) },
      from: () => query, rpc: mocks.rpc };
  },
}));
const input = {
  resumeText: 'Fictional candidate builds monthly reports.', jobText: 'Prepare reports and maintain dashboards for the finance team.',
  language: 'en', mode: 'verify', refreshRequestId: 'c84f6da2-49c3-4c5d-b597-588065070b86',
};
const run = async (payload = input) => await handler({
  httpMethod: 'POST', headers: { authorization: 'Bearer fixture' }, body: JSON.stringify(payload),
} as unknown as HandlerEvent, {} as HandlerContext, () => {}) as HandlerResponse;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.receipt.mockResolvedValue({ data: null });
  mocks.provider.mockResolvedValue({ score: 70, missingKeywords: [], strongMatches: [] });
  mocks.check.mockResolvedValue({ hasCredits: true });
  mocks.rpc.mockResolvedValue({ data: 0 });
});

it('debits the authenticated owner once and reconciles a retry after lost delivery', async () => {
  expect(await run()).toMatchObject({ statusCode: 200 });
  const inputHash = createHash('sha256').update(JSON.stringify([input.resumeText, input.jobText, input.language])).digest('hex');
  expect(mocks.rpc).toHaveBeenCalledWith('debit_assessment_refresh', {
    p_owner: 'owner', p_request: input.refreshRequestId, p_hash: inputHash, p_email: 'owner@example.test',
  });
  mocks.receipt.mockResolvedValue({ data: { input_hash: inputHash, credits_remaining: 0 } });
  mocks.check.mockResolvedValue({ hasCredits: false });
  expect(await run()).toMatchObject({ statusCode: 200 });
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  expect(mocks.consume).not.toHaveBeenCalled();
  expect(await run({ ...input, resumeText: 'Changed resume input that also meets the minimum.' })).toMatchObject({ statusCode: 409 });
  expect(mocks.provider).toHaveBeenCalledTimes(2);
});

it('reports a timeout with a request ID and never debits on provider failure', async () => {
  mocks.provider.mockRejectedValueOnce(Object.assign(new Error(input.resumeText), { name: 'TimeoutError' }));
  expect(await run()).toMatchObject({ statusCode: 504 });
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.capture).toHaveBeenCalledWith(new Error('Refresh assessment provider: TIMEOUT'),
    expect.objectContaining({ operationId: input.refreshRequestId, stage: 'provider' }));
  expect(JSON.stringify(mocks.capture.mock.calls)).not.toContain(input.resumeText);
});
