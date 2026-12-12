import { afterAll, afterEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('OPENROUTER_API_KEY', 'synthetic');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('BENCHMARK_DISABLE_USAGE_LOGGING', 'true');
});
vi.mock('../../lib/sentry.js', () => ({ initSentry: vi.fn(), captureError: vi.fn(), summarizeErrorForLog: () => ({}) }));
vi.mock('../optimize-stream.js', () => ({ default: vi.fn() }));
vi.mock('../../lib/supabase-client.js', () => ({ getSupabaseClient: () => ({
  auth: { getUser: async () => ({ data: { user: { id: 'synthetic', email: 'fixture@example.test' } } }) },
}) }));
vi.mock('../../lib/credit-manager.js', () => ({
  checkCredits: async () => ({ hasCredits: true, available: 10 }), consumeCredits: vi.fn(), isEmailVerified: () => true,
}));
vi.mock('../../lib/redis-cache.js', () => ({ buildOptimizeCacheKey: () => 'fixture', getCached: async () => null }));
import { executeAiContract } from '../../lib/ai-contracts/executor.js';
import { consumeCredits } from '../../lib/credit-manager.js';
import { captureError } from '../../lib/sentry.js';
import { runOptimization } from '../optimize.js';

const input = { resumeText: 'Prepared weekly reports.', jobDescription: 'Reporting analyst' };
const score = { score: 0, max: 0, reasoning: '' };
function provider(refuseAll = false) {
  const models: string[] = [];
  vi.stubGlobal('fetch', async (url: string, options: { body: string }) => {
    if (url !== 'https://openrouter.ai/api/v1/chat/completions') throw Error('Unexpected fixture destination');
    const { model } = JSON.parse(String(options.body));
    models.push(model);
    if (refuseAll || model === 'google/gemini-2.5-flash') {
      return Response.json({ error: { message: 'No endpoints found', code: 404 } }, { status: 404 });
    }
    if (model !== 'google/gemini-3.5-flash-lite') throw Error('Unknown fixture model');
    const output = { match_score: 0, after_score: 0,
      category_scores: { hard_skills: score, experience: score, education: score, soft_skills: score },
      original_headline: '', suggested_headline: '', original_summary: '', summary_rewrite: '',
      bullet_improvements: [], project_improvements: [],
      position_name_suggestion: { original: '', suggested: '', reason: '', is_necessary: false },
    };
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
  });
  return models;
}
afterEach(() => vi.unstubAllGlobals());
afterAll(() => vi.unstubAllEnvs());
it('validates a response through the successor Flash route', async () => {
  const models = provider();
  const result = await executeAiContract('optimize', input).catch((err: Error) => ({ error: err.name }));
  expect(models, models.includes('google/gemini-2.5-flash') ? 'retired provider' : 'unexpected route')
    .toEqual(['google/gemini-3.5-flash-lite']);
  expect(result).toMatchObject({ match_score: 0 });
});
it('classifies a provider refusal before charging', async () => {
  const models = provider(true);
  const response = await runOptimization({ httpMethod: 'POST', headers: { authorization: 'Bearer synthetic' },
    body: JSON.stringify({ resumeText: input.resumeText, jobText: input.jobDescription }),
    rawUrl: 'http://127.0.0.1/api/optimize', rawQuery: '', path: '/api/optimize',
    multiValueHeaders: {}, queryStringParameters: {}, multiValueQueryStringParameters: {}, isBase64Encoded: false,
  });
  expect(models).toHaveLength(1);
  expect(consumeCredits).not.toHaveBeenCalled();
  expect(JSON.parse(response.body)).toMatchObject({ code: 'AI_PROVIDER_ERROR', billingStateUnknown: false });
  expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ stage: 'provider', recovery: 'before-charge' }));
});
