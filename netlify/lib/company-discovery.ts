import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { normalizeText, normalizeTerms } from '../../src/lib/jobs/normalize.js';
import { SAUDI_STARTER_COMPANIES } from '../../src/lib/jobs/saudiStarterCompanies.js';
import { getProvider, type AtsSource } from './ats/index.js';
import { canonicalCareersUrl, toHandle } from './ats/probe.js';
import { formatWorkdayToken, parseWorkdayUrl } from './ats/workday.js';
import { decodeHtmlEntities } from './job-page-extract.js';
import { SafeFetchError, safeFetch, type SafeFetchResult } from './safe-fetch.js';

type DiscoveryStatus = 'found' | 'checking' | 'unverified' | 'unavailable';
type Board = { source: AtsSource; token: string; careers: string };
type VerifiedEmployer = Board & { name: string; aliases: string[]; verifiedOn: string; officialDomain: string | null };

const careerWords = /careers?|jobs?|vacanc|recruit|وظائف|توظيف/i;
const searchResult = z.object({ results: z.array(z.object({ url: z.string() })).max(10) });
const claimResult = z.discriminatedUnion('status', [
    z.object({ status: z.literal('claimed'), until: z.iso.datetime({ offset: true }) }),
    z.object({ status: z.enum(['found', 'checking', 'unverified', 'unavailable']) }),
]);

export function isCompanyName(value: string) {
    return value.length <= 120 && /[\p{L}\p{N}]/u.test(value) && /^[\p{L}\p{N}\p{M} &.'’(),،+_-]+$/u.test(value);
}

function knownBoard(url: string): Board | undefined {
    const coords = parseWorkdayUrl(url);
    if (coords) return { source: 'workday', token: formatWorkdayToken(coords), careers: url };
    const host = new URL(url).hostname;
    const workableTenant = /^([a-z0-9-]+)\.workable\.com$/.exec(host)?.[1];
    if (workableTenant && !['apply', 'www'].includes(workableTenant)) {
        return { source: 'workable', token: workableTenant, careers: `https://apply.workable.com/${workableTenant}/` };
    }
    const source = /^(boards|job-boards)(\.eu)?\.greenhouse\.io$/.test(host) ? 'greenhouse'
        : host === 'jobs.ashbyhq.com' ? 'ashby'
        : host === 'apply.workable.com' ? 'workable'
        : /^jobs(\.eu)?\.lever\.co$/.test(host) ? 'lever'
        : /^[a-z0-9-]+\.pinpointhq\.com$/.test(host) ? 'pinpoint' : null;
    if (!source) return;
    const token = toHandle(url);
    if (getProvider(source)?.isValidToken(token)) return { source, token, careers: url };
}

function domain(url: string) {
    return new URL(url).hostname.replace(/^(?:www|careers?|jobs?)\./, '');
}

function sameEmployerSite(a: string, b: string) {
    return domain(a) === domain(b);
}

function compact(value: string) {
    return normalizeText(value).replace(/[^\p{L}\p{N}]/gu, '');
}

function brandLabel(url: string) {
    const [suffix, label, preceding] = domain(url).split('.').reverse();
    const localSuffix = /^(?:sa|uk|ae|eg|jo|bh|kw|qa|om)$/.test(suffix ?? '')
        && /^(?:com|co|org|net|gov|edu)$/.test(label ?? '');
    return compact((localSuffix ? preceding : label) ?? '');
}

function brandAgrees(label: string, names: string[]) {
    return names.some(name => {
        const brand = compact(name);
        return brand.length >= 2 && (brand === label || (brand.length >= 4 && label.includes(brand)));
    });
}

function pageTitle(html: string) {
    return decodeHtmlEntities(html.match(/<title\b[^>]*>([^<]+)<\/title>/i)?.[1] ?? '');
}

function metadata(html: string, key: string) {
    for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
        const entries = Object.fromEntries([...tag[0].matchAll(/\b([\w-]+)\s*=\s*(["'])(.*?)\2/gi)]
            .map(([, name, , value]) => [name.toLowerCase(), decodeHtmlEntities(value)]));
        if (entries.property?.toLowerCase() === key) return entries.content;
    }
}

function organizationNames(html: string, site: string): string[] {
    const names: string[] = [];
    function visit(value: unknown, depth: number) {
        if (!value || typeof value !== 'object' || depth > 5) return;
        if (Array.isArray(value)) {
            value.forEach(node => visit(node, depth + 1));
            return;
        }
        const node = value as Record<string, unknown>;
        const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
        const official = typeof node.url === 'string' && canonicalCareersUrl(node.url);
        if (official && sameEmployerSite(site, official)
            && types.some(kind => typeof kind === 'string' && /Organization$|^(Corporation|LocalBusiness)$/.test(kind))) {
            for (const field of [node.name, node.legalName, node.alternateName].flat()) {
                if (typeof field === 'string' && isCompanyName(field.trim())) names.push(field.trim());
            }
        }
        visit(node['@graph'], depth + 1);
        visit(node.publisher, depth + 1);
    }
    for (const script of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
        try { visit(JSON.parse(script[1]), 0); } catch { /* Skip malformed blocks. */ }
    }
    const siteName = metadata(html, 'og:site_name')?.trim();
    const declaredUrl = canonicalCareersUrl(metadata(html, 'og:url') ?? '');
    if (siteName && isCompanyName(siteName) && declaredUrl && sameEmployerSite(site, declaredUrl)) names.push(siteName);
    return [...new Set(names)].slice(0, 12);
}

function nameMatches(query: string, name: string) {
    const requested = normalizeText(query);
    const declared = normalizeText(name);
    return declared === requested || (requested.length >= 3 && declared.includes(requested));
}

function publicLink(raw: string, base: string) {
    try {
        const address = new URL(decodeHtmlEntities(raw), base);
        // Workable vanity links on older official sites still use HTTP.
        if (address.protocol === 'http:' && /^[a-z0-9-]+\.workable\.com$/.test(address.hostname)) address.protocol = 'https:';
        return canonicalCareersUrl(address.href);
    } catch { return undefined; }
}

function careerLinks(page: SafeFetchResult) {
    const links = new Set<string>();
    for (const match of page.body.matchAll(/<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
        const url = publicLink(match[2], page.finalUrl);
        if (url && (knownBoard(url) || careerWords.test(new URL(url).pathname + ' ' + match[3].replace(/<[^>]*>/g, '')))) links.add(url);
        if (links.size >= 8) break;
    }
    return [...links];
}

async function readPage(url: string) {
    const page = await safeFetch(url, { timeoutMs: 2200, maxBytes: 1_000_000, maxRedirects: 3,
        headers: { 'user-agent': 'WatheqJobFeed/1.0' } });
    if ([401, 403, 429].includes(page.status) || page.status >= 500) throw new Error('Site unavailable');
    const resolved = canonicalCareersUrl(page.finalUrl);
    return page.status === 200 && resolved ? { ...page, finalUrl: resolved } : undefined;
}

export async function verifyEmployer(query: string, url: string): Promise<VerifiedEmployer | undefined> {
    const candidate = canonicalCareersUrl(url);
    if (!candidate || knownBoard(candidate)) return;
    let page = await readPage(candidate);
    if (!page || knownBoard(page.finalUrl)) return;

    const publishedNames = (evidence: SafeFetchResult) => {
        const found = organizationNames(evidence.body, evidence.finalUrl);
        // Legacy careers sites sometimes expose the brand only in their host and title.
        // Require the name to agree with both before using this fallback.
        const brand = brandLabel(evidence.finalUrl);
        if (brand.length >= 4 && compact(query) === brand && compact(pageTitle(evidence.body)).includes(brand)) found.push(query);
        return found;
    };
    let names = publishedNames(page);
    let identity = page;
    if (!names.some(name => nameMatches(query, name))) {
        const origin = new URL(page.finalUrl).origin;
        const parent = new URL(origin);
        parent.hostname = domain(origin);
        if (page.finalUrl === canonicalCareersUrl(parent.href)) return;
        const homepage = await readPage(parent.href);
        if (!homepage || !sameEmployerSite(homepage.finalUrl, page.finalUrl)) return;
        names = publishedNames(homepage);
        identity = homepage;
    }
    if (!names.some(value => nameMatches(query, value)) || !brandAgrees(brandLabel(identity.finalUrl), names)) return;
    const name = names[0];
    const links = careerLinks(identity);
    const isCareerPage = (address: string) => careerWords.test(new URL(address).pathname)
        || /^(careers?|jobs?)\./.test(new URL(address).hostname);
    const readLinkedBoard = async (urls: string[]) => {
        const candidates = urls.map(knownBoard).filter((board): board is Board =>
            Boolean(board && brandAgrees(compact(board.token.split(':')[0]), names)));
        const [first] = candidates;
        if (!first) return undefined;

        const hosted = await readPage(first.careers);
        const canonical = hosted && knownBoard(hosted.finalUrl);
        if (!hosted || canonical?.source !== first.source || canonical.token !== first.token) return undefined;
        const title = compact(pageTitle(hosted.body) + ' ' + (metadata(hosted.body, 'og:site_name') ?? ''));
        if (brandAgrees(title, names)) return first;

        // Some hosted boards have a generic title but link back to the employer.
        const tenantLinks = hosted.body.matchAll(/<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1/gi);
        for (const match of tenantLinks) {
            const address = publicLink(match[2], hosted.finalUrl);
            if (address && sameEmployerSite(address, identity.finalUrl)) return first;
        }
    };
    let board = await readLinkedBoard([...links, ...(page === identity ? [] : careerLinks(page))]);
    if (!board) {
        const careers = links.find(address => sameEmployerSite(address, identity.finalUrl) && address !== identity.finalUrl);
        if (!isCareerPage(page.finalUrl) && careers) {
            const careerPage = await readPage(careers);
            if (!careerPage) return;
            // Allow a first-party careers link to redirect directly to its hosted board.
            board = await readLinkedBoard([careerPage.finalUrl]);
            if (!board && sameEmployerSite(careerPage.finalUrl, identity.finalUrl)) {
                page = careerPage;
                board = await readLinkedBoard(careerLinks(page));
            }
        }
        if (!board && (isCareerPage(page.finalUrl) || page.finalUrl === careers)) {
            board = { source: 'jsonld', token: page.finalUrl, careers: page.finalUrl };
        }
    }
    return board && { ...board, name, aliases: normalizeTerms(names), verifiedOn: identity.finalUrl,
        officialDomain: domain(identity.finalUrl) };
}

async function webSearch(query: string, key: string) {
    const response = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ query: `${query} Saudi Arabia careers وظائف السعودية`, search_depth: 'basic',
            topic: 'general', max_results: 5, auto_parameters: false, include_answer: false, include_raw_content: false }),
        signal: AbortSignal.timeout(3000),
        redirect: 'error',
    });
    if (!response.ok) throw new Error('Search provider unavailable');
    return searchResult.parse(await response.json()).results.map(item => item.url);
}

const starterUrls = {
    greenhouse: 'https://job-boards.greenhouse.io/',
    ashby: 'https://jobs.ashbyhq.com/',
    workable: 'https://apply.workable.com/',
    lever: 'https://jobs.lever.co/',
    pinpoint: 'https://',
};

export async function discoverEmployers(
    db: SupabaseClient, query: string, suppliedUrl?: string, searchWeb = false,
): Promise<DiscoveryStatus> {
    const officialUrl = suppliedUrl ? canonicalCareersUrl(suppliedUrl) : undefined;
    if (!isCompanyName(query) || (suppliedUrl && !officialUrl)) return 'unverified';
    const starters = !officialUrl && !searchWeb ? SAUDI_STARTER_COMPANIES.filter(entry =>
        [entry.displayName, entry.displayNameAr].some(name => nameMatches(query, name))) : [];
    const key = createHash('sha256').update(JSON.stringify([normalizeText(query), officialUrl ?? (starters.length ? 'starter' : 'web')])).digest('hex');
    const result = await db.rpc('claim_company_search', { p_key: key });
    const claim = claimResult.safeParse(result.data);
    if (result.error || !claim.success) return 'unavailable';
    if (claim.data.status !== 'claimed') return claim.data.status;

    let outcome: DiscoveryStatus = 'unavailable';
    try {
        const verified: VerifiedEmployer[] = starters.map(entry => {
            const url = starterUrls[entry.source] + entry.token + (entry.source === 'pinpoint' ? '.pinpointhq.com' : '');
            return { source: entry.source, token: entry.token, careers: url, verifiedOn: url,
                name: entry.displayName, aliases: normalizeTerms([entry.displayName, entry.displayNameAr]), officialDomain: null };
        });
        if (!verified.length) {
            const apiKey = process.env.TAVILY_API_KEY;
            if (!officialUrl) {
                if (!apiKey) return outcome;
                const quota = await db.rpc('reserve_company_web_search');
                if (quota.error || quota.data !== true) return outcome;
            }
            const urls = officialUrl ? [officialUrl] : await webSearch(query, apiKey ?? '');
            const settled = await Promise.allSettled([...new Set(urls)].map(url => verifyEmployer(query, url)));
            for (const item of settled) if (item.status === 'fulfilled' && item.value) verified.push(item.value);
            if (!verified.length) {
                outcome = settled.some(item => item.status === 'rejected' &&
                    (!(item.reason instanceof SafeFetchError) || ['timeout', 'unreachable'].includes(item.reason.code)))
                    ? 'unavailable' : 'unverified';
                return outcome;
            }
        }
        let recorded = false;
        for (const employer of verified) {
            const registered = await db.rpc('register_discovered_employer', {
                p_source: employer.source, p_token: employer.token, p_name: employer.name,
                p_careers: employer.careers, p_verified_on: employer.verifiedOn, p_names: employer.aliases,
                p_domain: employer.officialDomain,
            });
            if (registered.error) return outcome;
            if (registered.data) recorded = true;
        }
        outcome = recorded ? 'found' : 'unverified';
        return outcome;
    } catch {
        return outcome;
    } finally {
        const ttl = outcome === 'found' ? 86_400_000 : outcome === 'unverified' ? 300_000 : 15_000;
        await db.from('company_search_leases').update({ outcome, lease_until: new Date(Date.now() + ttl).toISOString() })
            .eq('key', key).eq('lease_until', claim.data.until);
    }
}
