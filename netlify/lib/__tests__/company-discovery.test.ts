import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { discoverEmployers, verifyEmployer } from '../company-discovery.js';
import { SafeFetchError, safeFetch } from '../safe-fetch.js';

vi.mock('../safe-fetch.js', async importOriginal => ({
    ...await importOriginal<typeof import('../safe-fetch.js')>(),
    safeFetch: vi.fn(),
}));
const claimUntil = new Date(Date.now() + 45_000).toISOString();
const official = 'https://desertlabs.com/sa/careers';
const hosted = 'https://job-boards.greenhouse.io/desertlabs';
const identity = '<script type="application/ld+json">{"@type":"Organization","name":"Desert Labs","alternateName":"مختبرات الصحراء","url":"https://desertlabs.com"}</script>';
const page = (finalUrl: string, body: string) => ({ status: 200, finalUrl, body, redirects: [], headers: {} });
const provider = vi.fn();

function database(quota: unknown = true) {
    let leaseTaken = false;
    const rpc = vi.fn(async (name: string, _params?: Record<string, unknown>) => {
        if (name === 'claim_company_search') {
            const status = leaseTaken ? 'checking' : 'claimed';
            leaseTaken = true;
            return { data: { status, until: claimUntil }, error: null };
        }
        return { data: name === 'reserve_company_web_search' ? quota : 'company-id', error: null };
    });
    const eq = vi.fn();
    eq.mockReturnValueOnce({ eq }).mockResolvedValue({ error: null });
    const update = vi.fn(() => ({ eq }));
    const db = { rpc, from: vi.fn(() => ({ update })) } as unknown as SupabaseClient;
    return { db, rpc, update };
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('TAVILY_API_KEY', 'test-key');
    vi.stubGlobal('fetch', provider);
    provider.mockImplementation(async () => new Response(JSON.stringify({ results: [{ url: official }] })));
    vi.mocked(safeFetch).mockImplementation(async url => url === hosted
        ? page(hosted, '<title>Open jobs at Desert Labs</title>')
        : page(official, identity + `<a href="${hosted}">Apply</a>`));
});

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('employer discovery', () => {
    it.each(['Desert Labs', 'مختبرات الصحراء'])('discovers an unlisted hosted board from the official site for %s', async query => {
        const { db, rpc } = database();
        expect(await discoverEmployers(db, query)).toBe('found');
        expect(rpc).toHaveBeenCalledWith('register_discovered_employer', expect.objectContaining({
            p_name: 'Desert Labs', p_token: 'desertlabs', p_source: 'greenhouse',
            p_names: ['desert labs', 'مختبرات الصحراء'], p_verified_on: official,
        }));
        const [url, options] = provider.mock.calls[0];
        expect(url).toBe('https://api.tavily.com/search');
        expect(JSON.parse(options.body)).toMatchObject({ query: `${query} Saudi Arabia careers وظائف السعودية`, auto_parameters: false, search_depth: 'basic' });
    });

    it('accepts the employer’s own career board and rejects a bare hosted result', async () => {
        vi.mocked(safeFetch).mockResolvedValue(page(official, identity));
        expect(await verifyEmployer('Desert', official)).toMatchObject({ source: 'jsonld', token: official });
        expect(await verifyEmployer('Desert', hosted)).toBeUndefined();
    });


    it('uses an older HTTP Workable vanity link without fetching it over HTTP', async () => {
        vi.mocked(safeFetch).mockResolvedValueOnce(page(official, identity + '<a href="http://desertlabs.workable.com/">See careers</a>'))
            .mockResolvedValueOnce(page('https://apply.workable.com/desertlabs/', '<title>Desert Labs Careers</title>'));
        expect(await verifyEmployer('Desert Labs', official)).toMatchObject({ source: 'workable', token: 'desertlabs',
            careers: 'https://apply.workable.com/desertlabs/' });
        expect(safeFetch).toHaveBeenLastCalledWith('https://apply.workable.com/desertlabs/', expect.anything());
    });

    it('rejects a self-declared employer on an unrelated domain and an unrelated hiring tenant', async () => {
        const unrelated = 'https://lookalike.example/careers';
        vi.mocked(safeFetch).mockResolvedValueOnce(page(unrelated, identity.replace('https://desertlabs.com', unrelated)));
        expect(await verifyEmployer('Desert Labs', unrelated)).toBeUndefined();

        vi.mocked(safeFetch).mockResolvedValueOnce(page(official, identity + '<a href="https://job-boards.greenhouse.io/unrelated">Careers</a>'));
        vi.mocked(safeFetch).mockResolvedValueOnce(page('https://job-boards.greenhouse.io/unrelated', '<title>Unrelated Careers</title>'));
        expect(await verifyEmployer('Desert Labs', official)).toMatchObject({ source:'jsonld', token:official });
    });

    it('rejects a tenant whose public board has a conflicting employer identity', async () => {
        vi.mocked(safeFetch).mockResolvedValueOnce(page(official, identity + `<a href="${hosted}">Careers</a>`))
            .mockResolvedValueOnce(page(hosted, '<title>Conflicting Employer</title>'));
        expect(await verifyEmployer('Desert Labs', official)).toMatchObject({source:'jsonld'});
    });

    it('keeps parent and subsidiary names separate on a shared domain', async () => {
        const subsidiary = '<script type="application/ld+json">{"@type":"Organization","name":"Palm Foods","url":"https://desertlabs.com/companies/palm"}</script>';
        vi.mocked(safeFetch).mockResolvedValue(page(official, identity + subsidiary + `<a href="${hosted}">Careers</a>`));
        expect(await verifyEmployer('Palm Foods', official)).toBeUndefined();
        expect(await verifyEmployer('Desert Labs', official)).toMatchObject({ aliases: ['desert labs', 'مختبرات الصحراء'] });
    });

    it.each([
        ['Desert Labs', identity, 'Desert Labs'],
        ['مختبرات الصحراء', identity.replace('"Desert Labs"', '"مختبرات الصحراء"'), 'مختبرات الصحراء'],
    ])('recognizes %s on an independently branded and reciprocally linked hiring board', async (query, organization, title) => {
        const board = 'https://job-boards.greenhouse.io/dlgroup';
        vi.mocked(safeFetch).mockImplementation(async url => url === board
            ? page(board, `<title>Open jobs at ${title}</title><a href="https://desertlabs.com">Website</a>`)
            : page(official, organization + `<a href="${board}">Careers</a>`));
        expect(await verifyEmployer(query, official)).toMatchObject({ source: 'greenhouse', token: 'dlgroup' });
    });

    it('resolves individual vacancy URLs to one verified employer listing', async () => {
        const root = 'https://desertlabs.com';
        vi.mocked(safeFetch).mockImplementation(async url => {
            if (url === root + '/') return page(root, identity + `<a href="${official}">Careers</a>`);
            return page(url, identity);
        });
        const links = [root + '/jobs/123', root + '/jobs/456'];
        provider.mockResolvedValueOnce(Response.json({ results: links.map(url => ({ url })) }));
        const { db, rpc } = database();
        expect(await discoverEmployers(db, 'Desert Labs')).toBe('found');
        expect(rpc.mock.calls.filter(([name]) => name === 'register_discovered_employer')).toEqual([
            ['register_discovered_employer', expect.objectContaining({ p_token: official })],
        ]);
    });

    it.each(['+966 55 123 4567', '٠٥٥١٢٣٤٥٦٧', '055-123-4567'])('rejects phone-shaped input before external lookup (%s)', async query => {
        const { db, rpc } = database();
        expect(await discoverEmployers(db, query)).toBe('unverified');
        expect(rpc).not.toHaveBeenCalled();
        expect(provider).not.toHaveBeenCalled();
    });

    it('rejects an aggregator that mentions the employer but declares a different company', async () => {
        vi.mocked(safeFetch).mockResolvedValue(page('https://aggregator.example/jobs',
            '<meta property="og:url" content="https://aggregator.example/jobs"><meta property="og:site_name" content="Job Board">Desert Labs'));
        expect(await discoverEmployers(database().db, 'Desert Labs')).toBe('unverified');
    });

    it.each([false, null])('fails closed when quota cannot reserve a credit (%s)', async quota => {
        const { db } = database(quota);
        expect(await discoverEmployers(db, 'Desert Labs')).toBe('unavailable');
        expect(provider).not.toHaveBeenCalled();
    });

    it('reuses a known starter or an official link without web search', async () => {
        expect(await discoverEmployers(database().db, 'مزن')).toBe('found');
        expect(await discoverEmployers(database().db, 'Desert Labs', official)).toBe('found');
        expect(provider).not.toHaveBeenCalled();
    });

    it('combines concurrent requests under one lease and provider reservation', async () => {
        const { db, rpc } = database();
        const outcomes = await Promise.all([discoverEmployers(db, 'Desert Labs'), discoverEmployers(db, 'DESERT LABS')]);
        expect(outcomes).toEqual(['found', 'checking']);
        expect(provider).toHaveBeenCalledTimes(1);
        expect(rpc.mock.calls.filter(([name]) => name === 'reserve_company_web_search')).toHaveLength(1);
    });

    it('reports an unreachable board as unavailable', async () => {
        vi.mocked(safeFetch).mockRejectedValue(new SafeFetchError('timeout'));
        expect(await discoverEmployers(database().db, 'Desert Labs')).toBe('unavailable');
    });
});
