import { dropReason, deriveRoleTerms } from '../../src/lib/jobs/filters.js';
import { normalizeText, matchedRoleTerms } from '../../src/lib/jobs/normalize.js';
import { withinAgeWindow } from '../../src/lib/jobs/age.js';
import { SAUDI_STARTER_COMPANIES } from '../../src/lib/jobs/saudiStarterCompanies.js';
import type { FeedIntent, FeedPosting } from '../../src/lib/jobs/types.js';
import classifications from '../../src/lib/jobs/employer-classifications.json';

export const FEED_MATCH_CONTRACT = 'feed-match-v2';

/** Reviewed primary-source metadata; identity is the ATS pair, never a display name. */
export function classifyEmployer<T extends {
    source?: string; token?: string; company_category?: string; sector?: string | null;
    classification_source?: string | null; classification_verified_at?: string | null;
}>(company: T) {
    const reviewed = classifications[`${company.source}:${company.token}` as keyof typeof classifications];
    const databaseEvidence = company.classification_source ? {
        source: company.classification_source, verifiedAt: company.classification_verified_at ?? null,
        basis: 'Database-reviewed employer metadata.',
    } : null;
    const databaseTime = Date.parse(company.classification_verified_at ?? '');
    const auditedTime = Date.parse(reviewed?.verifiedAt ?? '');
    const newerDatabase = databaseTime >= auditedTime;
    const olderDatabase = Number.isFinite(databaseTime) && databaseTime < auditedTime;
    const useCategory = reviewed && !newerDatabase && reviewed.category !== 'unclassified'
        && (!company.company_category || company.company_category === 'unclassified' || olderDatabase);
    const useSector = reviewed && !newerDatabase && (!company.sector?.trim() || olderDatabase);
    const auditedEvidence = reviewed ? { source: reviewed.evidenceUrl, verifiedAt: reviewed.verifiedAt, basis: reviewed.basis } : null;
    const categoryEvidence = useCategory ? auditedEvidence : databaseEvidence;
    const sectorEvidence = useSector ? auditedEvidence : databaseEvidence;
    // A shared source describes the category when known; field evidence keeps mixed origins explicit.
    const evidence = useCategory || ((!company.company_category || company.company_category === 'unclassified') && useSector)
        ? auditedEvidence : databaseEvidence;
    return {
        ...company,
        company_category: useCategory ? reviewed.category : company.company_category,
        sector: useSector ? reviewed.sector : company.sector,
        classification_source: evidence?.source ?? company.classification_source ?? null,
        classification_verified_at: evidence?.verifiedAt ?? company.classification_verified_at ?? null,
        category_evidence: categoryEvidence,
        sector_evidence: sectorEvidence,
    };
}

const reviewedBoards = {
    'https://career.elm.sa/search/?q=': ['Elm', 'علم'],
    'https://jobs.ceermotors.com/search/?q=': ['Ceer', 'Ceer Motors', 'سير', 'شركة سير'],
} as const;

type Employer = { id: string; display_name: string; source: string; token: string; company_search_names?: string[] };

export function resolveEmployers(query: string, companies: Employer[]) {
    const needle = normalizeText(query);
    const exact = new Set<string>();
    const partial = new Set<string>();
    if (!needle) return { exact, partial };
    for (const company of companies) {
        const aliases = company.source === 'jsonld' ? reviewedBoards[company.token as keyof typeof reviewedBoards] ?? [] : [];
        const starter = SAUDI_STARTER_COMPANIES.find(entry => entry.source === company.source && entry.token === company.token);
        const names = [company.display_name, starter?.displayName, starter?.displayNameAr, ...aliases, ...company.company_search_names ?? []].map(normalizeText);
        if (names.includes(needle)) exact.add(company.id);
        else if (needle.length >= 2 && names.some(name => name.includes(needle))) partial.add(company.id);
    }
    return { exact, partial };
}

export function searchPostings(rows: FeedPosting[], intent: FeedIntent, page: {
    offset: number;
    limit: number;
    maxAgeDays?: number;
    query?: string;
    companies?: Employer[];
    employerId?: string;
}) {
    const roles = page.query?.trim() ? page.query.split(/[,،]/).map(role => role.trim().slice(0, 120)).filter(Boolean).slice(0, 10) : intent.targetRoles;
    if (!page.employerId && !roles.some(role => role.trim())) return { postings: [], nextOffset: null };
    const { exact, partial } = page.employerId ? { exact: new Set([page.employerId]), partial: new Set<string>() }
        : resolveEmployers(page.query ?? '', page.companies ?? []);
    const terms = deriveRoleTerms(page.employerId ? [] : roles);
    const filtered = rows.filter(row => {
        if (page.maxAgeDays !== undefined && !withinAgeWindow(row, page.maxAgeDays, Date.now())) return false;
        if (exact.size && !exact.has(row.companyId)) return false;
        return !dropReason(row, { ...intent, targetRoles: exact.size || partial.has(row.companyId) ? [] : roles });
    });
    filtered.sort((a, b) => matchedRoleTerms(b.title, terms).length - matchedRoleTerms(a.title, terms).length || (b.postedAt ?? b.firstSeenAt).localeCompare(a.postedAt ?? a.firstSeenAt) || a.id.localeCompare(b.id));
    const seen = new Set<string>();
    const results = exact.size || partial.size ? filtered.filter(row => {
        const key = row.applyUrl || row.id;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    }) : filtered;
    const end = page.offset + page.limit;
    return { postings: results.slice(page.offset, end), nextOffset: end < results.length ? end : null };
}
