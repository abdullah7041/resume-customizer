import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { runOptimization } from '../../functions/optimize.js';
import { FEATURE_COSTS } from '../credit-manager.js';

const fixture = vi.hoisted(() => ({
  provider: vi.fn(), rpc: vi.fn(), insert: vi.fn(), cache: new Map(), balance: 10,
  user: { id: '74be0bfb-7f56-4284-981e-f296175722c9', email: 'optimize@example.test', email_confirmed_at: '2026-01-01' },
}));
vi.mock('../openrouter-client.js', () => ({ callOpenRouter: fixture.provider }));
vi.mock('../optimization-jobs.js', async original => ({
  ...await original(), beginOptimizationDebit: async () => true,
}));
vi.mock('../redis-cache.js', async original => ({
  ...await original(), getCached: async key => fixture.cache.get(key),
  setCached: async (key, data) => fixture.cache.set(key, data),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: fixture.user } }) },
    rpc: fixture.rpc,
    from: table => table === 'user_credits'
      ? { select: () => ({ eq: () => ({ single: async () => ({ data: {
        credits_remaining: fixture.balance, purchased_credits_remaining: 0,
      } }) }) }) }
      : { insert: fixture.insert },
  }),
}));
vi.mock('../referral-manager.js', () => ({ completeReferral: async () => ({ completed: false }) }));

const original = 'حدّثت سجل الاستثناءات باستخدام Excel.';
const improved = 'استخدمت Excel لتحديث سجل الاستثناءات.';
const part = { score: 0, max: 15, reasoning: 'لا يوجد دليل' };
const body = JSON.stringify({
  resumeText: original, jobText: 'شركة في الرياض تطلب منسق عمليات لمتابعة الاستثناءات. تُفضّل خبرة Power BI.', language: 'ar',
});
const event = () => ({ httpMethod: 'POST', headers: {
  authorization: 'Bearer synthetic', 'x-watheq-operation-id': randomUUID(),
}, body });
const valid = {
  match_score: 40, after_score: 42, original_headline: '', suggested_headline: '', original_summary: '', summary_rewrite: '',
  category_scores: { experience: part, hard_skills: part, soft_skills: part, education: part },
  position_name_suggestion: { original: '', suggested: '', is_necessary: false, reason: '' },
  bullet_improvements: [{ original, improved, source_span: original, issue: 'الوضوح', rationale: 'يحافظ على المعنى',
    target_id: 'T1', evidence_references: [{ sourceId: 'S1', quote: original }] }],
};

beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'https://fixture.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'local-fixture');
  fixture.provider.mockReset();
  fixture.cache.clear();
  fixture.balance = 10;
  fixture.rpc.mockReset().mockImplementation(async (name, args) => {
    expect(name).toBe('consume_user_credits');
    expect(args.p_email).toBe(fixture.user.email);
    fixture.balance -= args.p_amount;
    return { data: fixture.balance };
  });
  fixture.insert.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

it('returns a grounded Arabic edit after a corrective response and debits only once across replay', async () => {
  fixture.provider.mockResolvedValueOnce('{}').mockResolvedValueOnce(JSON.stringify(valid));
  const request = event();
  for (const source of ['MISS', 'HIT']) {
    const result = await runOptimization(request);
    expect(result.statusCode).toBe(200);
    expect(result.headers['X-Cache']).toBe(source);
    expect(JSON.parse(result.body)).toMatchObject({
      cards: [{ exampleBefore: original, exampleAfter: improved }], creditsRemaining: 5,
    });
  }
  expect(fixture.provider).toHaveBeenCalledTimes(2);
  expect(fixture.rpc).toHaveBeenCalledTimes(1);
  expect(fixture.balance).toBe(10 - FEATURE_COSTS.optimize);
  expect(fixture.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    amount: -5, credits_before: 10, credits_after: 5, metadata: expect.objectContaining({ operation_id: request.headers['x-watheq-operation-id'] }),
  }));
});

it.each([
  ['malformed', 502, 'AI_CONTRACT_JSON_PARSE_FAILED', 2],
  ['timeout', 504, 'OPTIMIZE_TIMEOUT', 1],
])('leaves the balance intact for %s provider output', async (failure, status, code, attempts) => {
  if (failure === 'timeout') fixture.provider.mockRejectedValue(Object.assign(new Error('fixture timeout'), { name: 'TimeoutError', status: 504 }));
  else fixture.provider.mockResolvedValue('not JSON');
  const result = await runOptimization(event());
  expect(result.statusCode).toBe(status);
  expect(JSON.parse(result.body)).toMatchObject({ code, billingStateUnknown: false });
  expect(fixture.provider).toHaveBeenCalledTimes(attempts);
  expect(fixture.balance).toBe(10);
  expect(fixture.rpc).not.toHaveBeenCalled();
  expect(fixture.insert).not.toHaveBeenCalled();
});
