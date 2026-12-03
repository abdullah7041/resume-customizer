import type { Handler } from '@netlify/functions';
import { z } from 'zod';
import { withRateLimit } from '../lib/rate-limiter.js';
import { getSupabaseClient } from '../lib/supabase-client.js';
import { classifyEmployer, employerPostingLocation, FEED_MATCH_CONTRACT, resolveEmployers, searchPostings } from '../lib/job-search.js';
import { initSentry, captureError } from '../lib/sentry.js';
import type { CompanyLookup, FeedPosting } from '../../src/lib/jobs/types.js';
import { normalizeText } from '../../src/lib/jobs/normalize.js';
import { discoverEmployers, isCompanyName } from '../lib/company-discovery.js';
import { sendCrawl } from '../lib/dispatch-job-crawl.js';
import { jobRuntime } from '../lib/job-runtime.js';
import { autofixProbeStatus } from '../lib/autofix-probe.js';
initSentry();
const schema = z.object({ targetRoles: z.array(z.string().trim().min(1).max(120)).max(10), locations: z.array(z.string().max(100)).max(10).optional(), seniority: z.enum(['junior', 'mid', 'senior', 'lead', 'manager']).optional(), followedOnly: z.boolean().default(false), offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(50).default(20), maxAgeDays: z.number().min(1).max(365).optional() });
const searchSchema = schema.extend({
    query: z.string().trim().max(600).optional(),
    mode: z.literal('company').optional(),
    employerId: z.uuid().optional(),
    discoverAnother: z.boolean().optional(),
    recheckAt: z.iso.datetime({ offset: true }).optional(),
    officialUrl: z.string().trim().max(2048).optional(),
    cv: z.object({
    id: z.string().min(1).max(200), revision: z.string().regex(/^[a-f0-9]{64}$/), language: z.enum(['en', 'ar']),
}).optional() });
const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }, body: JSON.stringify(body) });
const companyColumns = 'id,display_name,company_category,sector,classification_source,classification_verified_at,last_status,last_fetched_at,last_success_at,careers_url,source,token,board_verified_at,board_verification_source,crawl_lease_until,last_listing_complete,company_search_names';
const freshnessMs = 3 * 3600000;

function domainOf(address: string | null) {
    try { return address ? new URL(address).hostname.replace(/^www\./, '') : null; }
    catch { return null; }
}

const baseHandler: Handler = async (event) => {
    const probe = autofixProbeStatus(event.headers['x-watheq-autofix-probe']);
    if (probe === 'rejected') return json(403, { status: 403, code: 'probe', message: 'Synthetic probe unavailable' });
    try {
        if (event.httpMethod !== 'POST')
            return json(405, { status: 405, code: 'method', message: 'Method not allowed' });
        const db = getSupabaseClient();
        if (!db)
            return json(503, { status: 503, code: 'unavailable', message: 'Search unavailable' });
        const token = (event.headers.authorization ?? event.headers.Authorization ?? '').replace(/^Bearer\s+/i, '');
        const { data: { user }, error: authError } = await db.auth.getUser(token);
        if (authError || !user)
            return json(401, { status: 401, code: 'auth', message: 'Sign in to search jobs' });
        let input: unknown;
        try {
            input = JSON.parse(event.body ?? '{}');
        }
        catch {
            return json(400, { status: 400, code: 'invalid', message: 'Invalid search' });
        }
        const parsed = searchSchema.safeParse(input);
        if (!parsed.success)
            return json(400, { status: 400, code: 'invalid', message: 'Invalid search' });
        if (process.env.JOB_CATALOGUE_ENABLED !== 'true')
            return json(503, { status: 503, code: 'catalogue_disabled', message: 'Catalogue search is not available yet' });
        const search = parsed.data;
        const companyQuery = search.mode === 'company' ? search.query?.trim() : undefined;
        if (search.mode === 'company' && (!companyQuery || !isCompanyName(companyQuery)))
            return json(400, { status: 400, code: 'company_name', message: 'Enter a company name' });
        const tracked = await db.from('user_tracked_companies').select('company_id').eq('user_id', user.id);
        if (tracked.error)
            throw tracked.error;
        const trackedIds = (tracked.data ?? []).map(row => row.company_id as string);
        const registry = await db.from('ats_companies').select(companyColumns).eq('catalog_enabled', true);
        if (registry.error)
            throw registry.error;
        const companies = (registry.data ?? []).map(company => ({ ...classifyEmployer(company), followed: trackedIds.includes(company.id) }));
        const dismissed = await db.from('user_job_feed_state').select('posting_id').eq('user_id', user.id).eq('state', 'dismissed');
        if (dismissed.error)
            throw dismissed.error;
        const hidden = new Set(dismissed.data?.map(row => row.posting_id));
        const names = new Map(companies.map(row => [row.id, row.display_name]));
        if (trackedIds.length) {
            const followed = await db.from('ats_companies').select(companyColumns).in('id', trackedIds);
            if (followed.error)
                throw followed.error;
            for (const row of followed.data ?? []) {
                if (companyQuery && !row.board_verified_at && !names.has(row.id)) continue;
                if (!names.has(row.id)) companies.push({ ...classifyEmployer(row), followed: true });
                names.set(row.id, row.display_name);
            }
        }
        const lookupPage = (companyLookup: CompanyLookup, source?: { name: string; careersUrl: string | null; checkedAt: string | null }) =>
            json(200, { postings: [], nextOffset: null, companies, companyLookup, lookupSource: source });
        let employerId: string | undefined;
        if (companyQuery) {
            const loadVerified = async () => {
                const result = await db.rpc('find_discovered_employers', { p_name: normalizeText(companyQuery) });
                if (result.error || !Array.isArray(result.data)) return false;
                for (const row of result.data) {
                    // Prefer the refreshed record after discovery, even when the board was in the directory.
                    const company = { ...classifyEmployer(row as NonNullable<typeof registry.data>[number]), followed: trackedIds.includes(row.id) };
                    const index = companies.findIndex(item => item.id === row.id);
                    if (index < 0) companies.push(company);
                    else companies[index] = company;
                    names.set(row.id, company.display_name);
                }
                return true;
            };
            const matching = () => {
                const { exact, partial } = resolveEmployers(companyQuery, companies);
                return new Set([...exact, ...partial]);
            };

            // Known boards still work if discovery or its database functions are unavailable.
            const loaded = await loadVerified();
            let matches = matching();
            if (!search.employerId && (search.officialUrl || search.discoverAnother || !matches.size)) {
                if (!loaded) return lookupPage({ status: 'unavailable' });
                const status = await discoverEmployers(db, companyQuery, search.officialUrl, search.discoverAnother);
                if (status !== 'found') return lookupPage({ status });
                if (!await loadVerified()) return lookupPage({ status: 'unavailable' });
                matches = matching();
            }
            const choices = companies.filter(company => matches.has(company.id));
            if (search.employerId) {
                if (!matches.has(search.employerId)) return lookupPage({ status: loaded ? 'unverified' : 'unavailable' });
                employerId = search.employerId;
            } else if (choices.length > 1) {
                return lookupPage({ status: 'choose', choices: choices.slice(0, 30).map(company => ({
                    id: company.id, name: company.display_name,
                    domain: domainOf(company.company_search_names?.length ? company.board_verification_source : company.careers_url)
                        ?? domainOf(company.careers_url),
                })) });
            } else {
                employerId = choices[0]?.id;
                if (!employerId) return lookupPage({ status: 'unverified' });
            }
        }

        const { exact, partial } = resolveEmployers(search.query ?? '', companies);
        const matched = employerId ? new Set([employerId]) : exact.size ? exact : partial;
        const eligible = new Set(search.followedOnly ? trackedIds : companies.map(company => company.id));
        const selected = employerId ? companies.find(company => company.id === employerId) : undefined;
        if (selected) {
            const checked = selected.last_success_at ?? (selected.last_status === 'ok' ? selected.last_fetched_at : null);
            const elapsed = Date.now() - Date.parse(checked ?? '');
            const recheck = search.recheckAt && Date.parse(search.recheckAt) === Date.parse(checked ?? '');
            if (recheck || selected.last_status !== 'ok' || !(elapsed >= 0 && elapsed <= freshnessMs)) {
                const source = { name: selected.display_name, checkedAt: checked, careersUrl: /^https:\/\//i.test(selected.careers_url ?? '') ? selected.careers_url : null };
                const lookup = (status: 'checking' | 'unavailable') => lookupPage({ status }, source);
                if (Date.parse(selected.crawl_lease_until ?? '') > Date.now()) return lookup('checking');
                if (!process.env.JOB_CRAWL_SECRET || !jobRuntime(event.rawUrl).origin) return lookup('unavailable');
                // Keep recent crawl failures visible before permitting retry.
                if (Date.now() - Date.parse(selected.last_fetched_at ?? '') < 30_000) return lookup('unavailable');
                const now = new Date().toISOString();
                const lease = new Date(Date.now() + 16 * 60_000).toISOString();
                const update = db.from('ats_companies').update({ crawl_lease_until: lease }).eq('id', selected.id)
                    .or(`crawl_lease_until.is.null,crawl_lease_until.lt.${now}`);
                const claim = await (selected.last_fetched_at ? update.eq('last_fetched_at', selected.last_fetched_at) : update.is('last_fetched_at', null))
                    .select('id').maybeSingle();
                if (claim.error) return lookup('unavailable');
                if (claim.data) {
                    const dispatched = await sendCrawl([selected.id], event.rawUrl, 1800);
                    if (dispatched === 'rejected') {
                        await db.from('ats_companies').update({ crawl_lease_until: null })
                            .eq('id', selected.id).eq('crawl_lease_until', lease);
                        return lookup('unavailable');
                    }
                    // A lost acknowledgement can still mean the worker started.
                }
                return lookup('checking');
            }
        }

        const ids = employerId ? [employerId] : [...new Set([...(exact.size ? [] : eligible), ...matched])];
        const matchedEmployers = new Map(companies.filter(company => matched.has(company.id)).map(company => [company.id, company]));
        const openCompanies = new Set<string>();
        const unresolvedCompanies = new Set<string>();
        if (!parsed.data.query && !parsed.data.targetRoles.length) return json(200, {postings:[], nextOffset:null, companies});
        const postings: FeedPosting[] = [];
        // ponytail: scan lightweight catalogue rows server-side; move ranking to a SQL RPC if catalogue latency approaches the function budget.
        // Keep descriptions on demand. Process server-side so the browser only receives a result page.
        for (let offset = 0; ids.length; offset += 500) {
            const result = await db.from('job_postings').select('id,company_id,title,location,apply_url,posted_at,publication_kind,publication_precision,first_seen_at,last_seen_at').in('company_id', ids).is('closed_at', null).order('id').range(offset, offset + 499);
            if (result.error)
                throw result.error;
            for (const row of result.data ?? []) {
                if (employerId && row.company_id !== employerId) continue;
                const company = matchedEmployers.get(row.company_id);
                if (company?.last_listing_complete === false && row.last_seen_at !== company.last_success_at) continue;
                const posting: FeedPosting = { id: row.id, companyId: row.company_id, companyName: names.get(row.company_id) ?? '',
                    title: row.title, location: company && /^(?:[\p{L}\p{N} -]+,\s*)?(?:sa|sau)$/iu.test(row.location?.trim())
                        ? row.location.replace(/\b(?:sa|sau)$/i, 'Saudi Arabia') : row.location,
                    applyUrl: row.apply_url, postedAt: row.posted_at,
                    publicationKind: row.publication_kind, publicationPrecision: row.publication_precision, firstSeenAt: row.first_seen_at };
                if (company) {
                    const location = employerPostingLocation(posting);
                    if (location === 'unknown') unresolvedCompanies.add(row.company_id);
                    if (location !== 'saudi') continue;
                    openCompanies.add(row.company_id);
                }
                if (eligible.has(row.company_id) && !hidden.has(row.id) && /^https:\/\//i.test(row.apply_url)) postings.push(posting);
            }
            if ((result.data?.length ?? 0) < 500)
                break;
        }
        const page = searchPostings(postings, parsed.data, { ...parsed.data, companies, employerId });
        const employerMatches = companies.filter(company => matched.has(company.id)).map(company => {
            const checked = company.last_success_at ?? (company.last_status === 'ok' ? company.last_fetched_at : null);
            const freshness = Date.now() - Date.parse(checked ?? '');
            const status = company.last_status !== 'ok' || !(freshness >= 0 && freshness <= freshnessMs) ? 'unavailable'
                : openCompanies.has(company.id) ? 'has_vacancies'
                    : company.last_listing_complete !== true || unresolvedCompanies.has(company.id) ? 'unavailable' : 'no_vacancies';
            return { id: company.id, name: company.display_name, checkedAt: checked,
                careersUrl: /^https:\/\//i.test(company.careers_url ?? '') ? company.careers_url : null,
                status, partial: company.last_listing_complete === false || unresolvedCompanies.has(company.id) };
        });
        const cv = parsed.data.cv;
        if (!cv || !page.postings.length) return json(200, { ...page, companies, employerMatches });
        const history = await db.rpc('read_feed_checks', {
            p_user: user.id, p_postings: page.postings.map(posting => posting.id),
            p_resume: cv.id, p_revision: cv.revision, p_language: cv.language, p_contract: FEED_MATCH_CONTRACT,
        });
        if (history.error) {
            captureError(new Error('Feed check history read failed'), { function: 'job-search' });
            return json(200, { ...page, companies, employerMatches, historyUnavailable: true });
        }
        const checks = Object.fromEntries((history.data ?? []).map((row: { posting_id: string; job_revision: string | null; match: unknown }) =>
            [row.posting_id, row.match ? { status: 'ready', match: row.match, jobRevision: row.job_revision } : { status: 'stale' }]));
        return json(200, { ...page, companies, employerMatches, checks });
    }
    catch {
        captureError(new Error('Job search failed'), probe === 'authorized' ? { synthetic: true } : { function: 'job-search' });
        return json(503, { status: 503, code: 'search_failed', message: 'Could not search jobs. Try again.' });
    }
};

export const handler = withRateLimit('job-search', baseHandler);
