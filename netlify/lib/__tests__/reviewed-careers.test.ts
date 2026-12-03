import { afterEach, expect, it, vi } from 'vitest';
import { jsonld } from '../ats/jsonld.js';
import { safeFetch } from '../safe-fetch.js';

vi.mock('../safe-fetch', () => ({ safeFetch: vi.fn(), assertPublicHttpUrl: vi.fn(), SafeFetchError: Error }));
const mockFetch = vi.mocked(safeFetch);
const board = 'https://career.elm.sa/search/?q=';
const serve = (body: string) => ({ status: 200, body, finalUrl: board, headers: {}, redirects: [] });
const listing = '<span class="paginationLabel">Results <b>1 – 1</b> of <b>1</b></span><a href="/job/Riyadh-Analyst/123/">Analyst</a>';
const detail = '<script type="application/ld+json">{"@type":"JobPosting","title":"Analyst","description":"Reporting","datePosted":"2026-12-02"}</script>';
afterEach(() => mockFetch.mockReset());

it('only permits closure reconciliation from a complete count and readable posting details', async () => {
  mockFetch.mockResolvedValueOnce(serve(listing)).mockResolvedValueOnce(serve(detail));
  expect(await jsonld.fetchPostings({ source: 'jsonld', token: board })).toMatchObject({
    ok: true, completeListing: true, postings: [{ title: 'Analyst', externalId: '123' }],
  });
});
it('distinguishes a confirmed empty board from missing detail or layout changes', async () => {
  mockFetch.mockResolvedValueOnce(serve('<div id="noresults">There are currently no open positions matching</div>'));
  expect(await jsonld.fetchPostings({ source: 'jsonld', token: board })).toMatchObject({ ok: true, completeListing: true, postings: [] });
  mockFetch.mockResolvedValueOnce(serve(listing)).mockRejectedValueOnce(new Error('network timeout'));
  expect(await jsonld.fetchPostings({ source: 'jsonld', token: board })).toMatchObject({ ok: false, postings: [] });
  mockFetch.mockResolvedValueOnce(serve('<div>Sign in</div>'));
  expect(await jsonld.fetchPostings({ source: 'jsonld', token: board })).toMatchObject({ ok: false, postings: [] });
});

it('accepts explicit empty results only on an unfiltered discovered listing', async () => {
  const token = 'https://careers.example.com/search/?q=';
  const html = '<div id="noresults">There are currently no open positions matching</div>';
  mockFetch.mockResolvedValue({ ...serve(html), finalUrl: token });
  expect(await jsonld.fetchPostings({ source: 'jsonld', token })).toMatchObject({ ok: true, completeListing: true, postings: [] });
  expect(await jsonld.fetchPostings({ source: 'jsonld', token: token + 'analyst' })).toMatchObject({ ok: false });
});

it('reads the Elm listing prefix and SuccessFactors JobPosting microdata with nested descriptions', async () => {
  const microdata = '<div itemtype="http://schema.org/JobPosting"><meta itemprop="streetAddress" content="Riyadh, SA"><meta itemprop="datePosted" content="Wed Dec 02 00:00:00 UTC 2026"><span itemprop="title">Analyst</span><span itemprop="description"><span>Reporting</span><span>Forecasting</span></span></div>';
  mockFetch.mockResolvedValueOnce(serve(listing.replace('/job/', '/elm/job/'))).mockResolvedValueOnce(serve(microdata));
  expect(await jsonld.fetchPostings({ source: 'jsonld', token: board })).toMatchObject({
    ok: true, completeListing: true, postings: [{ location: 'Riyadh, SA', title: 'Analyst',
      description: expect.stringMatching(/Reporting.*Forecasting/s), publicationPrecision: 'date' }],
  });
});
