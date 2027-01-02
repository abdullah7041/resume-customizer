import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandlerEvent, HandlerContext } from '@netlify/functions';

const mocks = vi.hoisted(() => ({
  sendBatch: vi.fn(),
  listUsers: vi.fn(),
  from: vi.fn(),
}));

vi.mock('../../lib/email-service.js', () => ({
  sendMonthlyUsageSummaryBatch: mocks.sendBatch,
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { admin: { listUsers: mocks.listUsers } },
    from: mocks.from,
  }),
}));

vi.mock('../../lib/sentry.js', () => ({
  redactForLog: (value: unknown) => String(value),
  summarizeErrorForLog: (error: unknown) => ({ message: String(error) }),
}));

const buildEvent = () =>
  ({ headers: { 'x-netlify-internal-functions': 'true' }, httpMethod: 'POST' }) as unknown as HandlerEvent;

/**
 * The two reads the handler makes before building recipients.
 *
 * `user_credits` is awaited straight off `.select()`; `credit_transactions` adds
 * `.gte()`. Both have to be thenable at the level the handler awaits, or the
 * destructure yields undefined and the run quietly takes the no-credits fallback
 * instead of the path being tested.
 */
const supabaseTable = (table: string) => {
  const rows = { data: [], error: null };
  if (table === 'credit_transactions') {
    return { select: () => ({ gte: () => Promise.resolve(rows) }) };
  }
  return { select: () => Promise.resolve(rows) };
};

describe('cron-monthly-summary reporting', () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.sendBatch.mockReset();
    mocks.listUsers.mockReset();
    mocks.from.mockReset();
    mocks.from.mockImplementation(supabaseTable);
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('keeps each recipient’s transactions, date formatting and batch order on a retry after a failed read', async () => {
    const one = 'one@example.invalid';
    const two = 'two@example.invalid';
    const now = new Date().toISOString();
    mocks.listUsers.mockResolvedValue({ data: { users: [{ email: two }, { email: one }] } });
    const credits = [
      { email: one, credits_total: 20, credits_remaining: 15, last_reset_date: '2026-01-15T12:00:00' },
      { email: two, credits_total: 0, credits_remaining: 0, last_reset_date: 'invalid' },
    ];
    const transactions = [
      { email: one, amount: -3, feature: 'match', created_at: now },
      { email: two, amount: 4, feature: 'gift', created_at: now },
      { email: one, amount: -2, feature: 'match', created_at: now },
      { email: one, amount: -1, feature: 'expired', created_at: '2000-01-01' },
      { email: one, amount: -1, feature: 'undated', created_at: 'invalid' },
      { email: one.toUpperCase(), amount: -5, feature: 'match', created_at: now },
    ];
    const gte = vi.fn()
      .mockResolvedValueOnce({ data: null, error: new Error('read failed') })
      .mockResolvedValueOnce({ data: transactions, error: null });
    mocks.from.mockImplementation(table => table === 'credit_transactions'
      ? { select: () => ({ gte }) }
      : { select: () => Promise.resolve({ data: credits, error: null }) });
    mocks.sendBatch.mockResolvedValue({ successCount: 2, failureCount: 0, errors: [] });

    const { handler } = await import('../cron-monthly-summary.js');
    const run = () => handler(buildEvent(), {} as HandlerContext, () => {});
    await expect(run()).resolves.toMatchObject({ statusCode: 500 });
    expect(mocks.sendBatch).not.toHaveBeenCalled();
    await expect(run()).resolves.toMatchObject({ statusCode: 200 });
    expect(mocks.sendBatch).toHaveBeenCalledExactlyOnceWith([
      { email: two, userName: 'two', language: 'en', stats: {
        totalUsed: 0, remaining: 0, totalActions: 1, usagePercentage: 0,
        nextResetDate: 'Invalid Date', breakdown: { gift: { count: 1, credits: 0 } },
      } },
      { email: one, userName: 'one', language: 'en', stats: {
        totalUsed: 5, remaining: 15, totalActions: 2, usagePercentage: 0.25,
        nextResetDate: 'February 14, 2026', breakdown: { match: { count: 2, credits: 5 } },
      } },
    ]);
  });

  it('counts the summaries that were delivered, not the ones it tried to send', async () => {
    // Reporting every recipient as processed regardless of outcome makes a run
    // where the provider rejected two of three look identical to a clean one —
    // and this is a scheduled function nobody watches.
    mocks.listUsers.mockResolvedValue({
      data: {
        users: [
          { id: 'u1', email: 'one@example.com', user_metadata: {} },
          { id: 'u2', email: 'two@example.com', user_metadata: {} },
          { id: 'u3', email: 'three@example.com', user_metadata: {} },
        ],
      },
      error: null,
    });
    mocks.sendBatch.mockResolvedValue({
      successCount: 1,
      failureCount: 2,
      errors: [
        { email: 'two@example.com', error: 'invalid recipient' },
        { email: 'three@example.com', error: 'invalid recipient' },
      ],
    });

    const { handler } = await import('../cron-monthly-summary.js');
    const response = await handler(buildEvent(), {} as HandlerContext, () => {});

    // All three are still sent — users with no credits row fall back to empty
    // stats rather than being dropped — so the gap between 3 and 1 is delivery.
    expect(mocks.sendBatch).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ email: 'one@example.com' }),
      expect.objectContaining({ email: 'two@example.com' }),
      expect.objectContaining({ email: 'three@example.com' }),
    ]));

    const body = JSON.parse((response as { body: string }).body);
    expect(body.usersProcessed).toBe(1);
    expect(body.emailFailures).toBe(2);
  });
});
