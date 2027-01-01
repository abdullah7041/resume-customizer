import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import type { HandlerContext, HandlerEvent, HandlerResponse } from '@netlify/functions';
import { handler } from '../job-search.js';

const mocks = vi.hoisted(() => ({ client: vi.fn() }));
vi.mock('../../lib/supabase-client.js', () => ({ getSupabaseClient: mocks.client }));
vi.mock('../../lib/rate-limiter.js', () => ({ withRateLimit: (_: string, fn: unknown) => fn }));
vi.mock('../../lib/sentry.js', () => ({ initSentry: vi.fn(), captureError: vi.fn() }));

const now = Date.parse('2027-01-10T12:00:00Z');
const company = { id: 'company', display_name: 'Example', last_status: 'ok',
    last_listing_complete: true, last_success_at: new Date(now).toISOString() };
const job = {
    id: 'last', company_id: company.id, title: 'Software Engineer', location: 'Riyadh',
    posted_at: null, publication_kind: 'unknown', first_seen_at: new Date(now).toISOString(),
    apply_url: 'https://example.invalid/job',
};

async function search(query = 'Software Engineer', maxAgeDays?: number) {
    const response = await handler({
        rawUrl: 'https://example.invalid/.netlify/functions/job-search', rawQuery: '',
        path: '/.netlify/functions/job-search', multiValueHeaders: {}, isBase64Encoded: false,
        queryStringParameters: {}, multiValueQueryStringParameters: {},
        httpMethod: 'POST', headers: { authorization: 'Bearer synthetic' },
        body: JSON.stringify({ query, targetRoles: [], maxAgeDays }),
    } satisfies HandlerEvent, {} as HandlerContext, () => {}) as HandlerResponse;
    return { status: response.statusCode, ...JSON.parse(response.body!) };
}

// Exercise the installed PostgREST builder. Only its HTTP transport is synthetic.
function catalogue(total: number, failAt?: number, reported: number | '*' = total) {
    const calls: URLSearchParams[] = [];
    const counted: number[] = [];
    const stats = { calls, counted, active: 0, peak: 0 };
    const db = createClient('https://fixture.invalid', 'synthetic', {
        accessToken: async () => 'synthetic',
        global: { fetch: async (url, options) => {
            const { pathname, searchParams: params } = new URL(String(url));
            if (pathname.endsWith('/ats_companies')) return Response.json([company]);
            if (!pathname.endsWith('/job_postings')) return Response.json([]);
            const offset = Number(params.get('offset'));
            const size = Math.min(total - offset, Number(params.get('limit')));
            const count = new Headers(options?.headers).get('prefer') === 'count=exact';
            if (count) counted.push(offset);
            calls.push(params);
            stats.peak = Math.max(stats.peak, ++stats.active);
            await new Promise(resolve => setImmediate(resolve));
            stats.active--;
            if (offset === failAt) return Response.json({ message: 'unavailable' }, { status: 403 });
            const data = Array.from({ length: size }, (_, i) => offset + i === total - 1
                ? job : { ...job, id: String(offset + i), title: 'Sales Associate' });
            return Response.json(data, { headers: {
                'Content-Range': `${offset}-${offset + size - 1}/${count ? reported : '*'}`,
            } });
        } },
    });
    mocks.client.mockReturnValue({ from: db.from.bind(db), auth: { getUser: async () => ({ data: { user: { id: 'owner' } } }) } });
    return stats;
}

beforeEach(() => {
    vi.stubEnv('JOB_CATALOGUE_ENABLED', 'true');
    vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('bounds parallel reads and finds the last row without requesting a page past the count', async () => {
    const reads = catalogue(3000);
    expect(await search()).toMatchObject({ status: 200, postings: [{ id: 'last' }], nextOffset: null });
    expect(reads.calls.map(p => Number(p.get('offset'))).sort((a, b) => a - b)).toEqual([0, 500, 1000, 1500, 2000, 2500]);
    expect(reads.counted).toEqual([0]);
    expect(reads.peak).toBe(4);
    for (const p of reads.calls) {
        expect(p.get('company_id')).toBe('in.(company)');
        expect(p.get('closed_at')).toBe('is.null');
        expect(p.get('order')).toBe('id.asc');
        expect(p.has('or')).toBe(false);
    }
});

it('keeps undated jobs and the full seventh day, with one fixed cutoff across pages', async () => {
    const reads = catalogue(501);
    expect(await search('Software Engineer', 7)).toMatchObject({ status: 200, postings: [{ id: 'last' }] });
    expect(reads.calls.map(p => p.get('or'))).toEqual(Array(2).fill(
        '(publication_kind.eq.unknown,posted_at.is.null,posted_at.gte.2027-01-02T12:00:00.000Z)'));
});

it('retains the strict 24 hour check and leaves employer vacancy evidence unfiltered', async () => {
    const reads = catalogue(1);
    expect(await search('Software Engineer', 1)).toMatchObject({ status: 200, postings: [] });
    expect(reads.calls[0].get('posted_at')).toBe('gte.2027-01-09T12:00:00.000Z');
    for (const name of ['Example', 'Exam']) {
        const result = await search(name, 1);
        expect(result).toMatchObject({ status: 200, postings: [], employerMatches: [{ status: 'has_vacancies' }] });
        expect(reads.calls[reads.calls.length - 1].has('posted_at')).toBe(false);
    }
});

it('fails the whole request on a failed page and returns complete results on retry', async () => {
    const reads = catalogue(3001, 1000);
    expect(await search()).toMatchObject({ status: 503, code: 'search_failed' });
    expect(reads.calls).toHaveLength(5);
    catalogue(3001);
    expect(await search()).toMatchObject({ status: 200, postings: [{ id: 'last' }] });
});

it('continues sequentially when the response has no count', async () => {
    const reads = catalogue(1001, undefined, '*');
    expect(await search()).toMatchObject({ status: 200, postings: [{ id: 'last' }] });
    expect(reads.calls).toHaveLength(3);
    expect(reads.peak).toBe(1);
});

it.each([[501, 502], [1001, 999]])('rejects changed page sizes (%i rows for count %i)', async (total, reported) => {
    catalogue(total, undefined, reported);
    expect(await search()).toMatchObject({ status: 503, code: 'search_failed' });
});
