import { afterEach, expect, it, vi } from 'vitest';
import { workday } from '../ats/workday.js';
import { workable } from '../ats/workable.js';
import { ashby, greenhouse, lever, pinpoint } from '../ats/index.js';

afterEach(() => vi.unstubAllGlobals());

it.each([
    { provider: greenhouse, unreadable: { jobs: [{ id: 'job' }] }, empty: { jobs: [] } },
    { provider: ashby, unreadable: { jobs: [{ id: 'job', isListed: true }] }, empty: { jobs: [{ id: 'hidden', isListed: false }] } },
    { provider: lever, unreadable: [{ id: 'job' }], empty: [] },
    { provider: pinpoint, unreadable: { data: [{ id: 'job' }] }, empty: { data: [] } },
])('does not trust an unreadable $provider.source listing as empty', async ({ provider, unreadable, empty }) => {
    const board = { source: provider.source, token: 'employer' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(unreadable)).mockResolvedValueOnce(Response.json(empty)));
    expect(await provider.fetchPostings(board)).toMatchObject({ ok: true, completeListing: false, postings: [] });
    expect(await provider.fetchPostings(board)).toMatchObject({ ok: true, completeListing: true, postings: [] });
});

it('marks a Workday listing incomplete when an empty second page contradicts the declared total', async () => {
    const fetch = vi.fn()
        .mockResolvedValueOnce(Response.json({total: 2, jobPostings: [{
            title: 'Engineer', externalPath: '/job/riyadh/engineer', bulletFields: ['job-id'],
        }]}))
        .mockResolvedValueOnce(Response.json({jobPostings: []}));
    vi.stubGlobal('fetch', fetch);
    const result = await workday.fetchPostings({source: 'workday', token: 'employer:wd1:careers'});
    expect(result).toMatchObject({ok: true, completeListing: false, postings: [{title: 'Engineer'}]});
});

it('keeps a valid vacancy from a Workable response with an unreadable second vacancy', async () => {
    const fetch = vi.fn()
        .mockResolvedValueOnce(Response.json({total: 2, results: [
            {title:'Engineer', shortcode:'job-id'}, {title:'Unreadable vacancy'},
        ]}))
        .mockResolvedValueOnce(Response.json({jobs: []}));
    vi.stubGlobal('fetch', fetch);
    const result = await workable.fetchPostings({source: 'workable', token: 'employer'});
    expect(result).toMatchObject({ok: true, completeListing: false, postings: [{title: 'Engineer'}]});
});
