import { publication } from './publication.js';
// Workable v3 board API: POST, 10 jobs per page, cursor returned as `nextPage` and
// echoed back as `{"token": ...}`. There is no apply URL in the payload, so the
// canonical one is built from the shortcode.
//
// Descriptions are not in the list payload. The v1 widget endpoint returns them
// for the whole account in one call, so the JD still costs one request per
// company rather than one per job.

import { boundDescription, getJson, isPlainToken, postJson, stripHtml } from './http.js';
import type { AtsProvider, CompanyRef, FetchOutcome, ProbeResult, RawPosting } from './types.js';

interface WorkableJob {
  id?: string | number;
  shortcode?: string;
  title?: string;
  /** Verified live 2026-08-29: the v3 list field is `published`, not `published_on`. */
  published?: string;
  state?: string;
  location?: { city?: string; country?: string };
}

interface WorkablePage {
  /** Verified live 2026-08-29: v3 returns `results`, not `jobs`. */
  results?: WorkableJob[];
  total?: number;
  nextPage?: string;
}

const MAX_PAGES = 20;

const listUrl = (token: string) =>
  `https://apply.workable.com/api/v3/accounts/${encodeURIComponent(token)}/jobs`;

const widgetUrl = (token: string) =>
  `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(token)}?details=true`;

export const workable: AtsProvider = {
  source: 'workable',

  isValidToken: isPlainToken,

  async fetchPostings(ref: CompanyRef): Promise<FetchOutcome> {
    const collected: WorkableJob[] = [];
    let cursor: string | undefined;
    let pages = 0;
    let total: number | undefined;

    do {
      const response = await postJson(listUrl(ref.token), cursor ? { token: cursor } : {});
      if (!response.ok) {
        return { ok: false, status: response.status, postings: [], error: response.error, ...(response.retryAt ? { retryAt: response.retryAt } : {}) };
      }

      const page = response.body as WorkablePage;
      if (!Array.isArray(page?.results)) {
        return { ok: false, status: 200, postings: [], error: 'unexpected workable payload' };
      }

      if (pages === 0 && Number.isSafeInteger(page.total)) total = page.total;
      collected.push(...page.results);
      cursor = page.nextPage;
      pages += 1;
    } while (cursor && pages < MAX_PAGES);

    const descriptions = await fetchDescriptions(ref.token);

    const postings: RawPosting[] = collected.map((job) => ({
      externalId: String(job.shortcode ?? job.id ?? ''),
      title: (job.title ?? '').trim(),
      location: [job.location?.city, job.location?.country].filter(Boolean).join(', '),
      applyUrl: job.shortcode
        ? `https://apply.workable.com/${ref.token}/j/${job.shortcode}/`
        : '',
      ...publication(job.published),
      description: descriptions.get(String(job.shortcode ?? '')) ?? '',
    }));

    const valid = postings.filter(p => p.externalId && p.title && p.applyUrl);
    return { ok: true, status: 200, postings: valid,
      completeListing: !cursor && valid.length === collected.length && (total === undefined || total === valid.length)
        && new Set(valid.map(p => p.externalId)).size === valid.length };
  },

  async probe(token: string): Promise<ProbeResult> {
    if (!isPlainToken(token)) return { found: false, count: 0 };
    const response = await postJson(listUrl(token), {});
    if (!response.ok) return { found: false, count: 0 };
    const body = response.body as WorkablePage;
    const count = body?.total ?? body?.results?.length ?? 0;

    // Workable answers 200 {"total":0,"results":[]} for a handle that is not an
    // account at all — verified live 2026-08-29 with "tabby", which is a Pinpoint
    // company. That is the SmartRecruiters pathology, so a zero from Workable is
    // not evidence the company exists and must never become a candidate. The cost
    // is a real Workable employer with no open roles today going unresolved, which
    // is the right way round: a miss can be corrected by pasting a board link, an
    // invented company cannot be noticed at all.
    if (count <= 0) return { found: false, count: 0 };
    return { found: true, count };
  },
};

/** One widget call per company; a failure just means titles-only for this run. */
async function fetchDescriptions(token: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const response = await getJson(widgetUrl(token));
  if (!response.ok) return map;

  const jobs = (response.body as { jobs?: { shortcode?: string; description?: string }[] })?.jobs;
  if (!Array.isArray(jobs)) return map;

  for (const job of jobs) {
    if (!job.shortcode) continue;
    map.set(job.shortcode, boundDescription(stripHtml(job.description ?? '')));
  }
  return map;
}
