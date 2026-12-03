import { supabase } from '@/services/supabase';
import { assertPrivateSession, getPrivateSessionRevision } from '@/lib/auth/privateSession';
import type { CompanyLookup, FeedIntent, FeedPosting } from '@/lib/jobs/types';
import type { MatchResult } from '@/types/analysis';
import { fingerprintText } from '@/lib/match/assessmentContext';
export interface CatalogueCompany {
    id: string;
    display_name: string;
    company_category: string;
    sector: string | null;
    last_status: string;
    last_fetched_at: string | null;
    source: string;
    token: string;
    followed: boolean;
}
export interface JobSearchPage {
    postings: FeedPosting[];
    companies: CatalogueCompany[];
    employerMatches?: { id: string; name: string; checkedAt: string | null; careersUrl: string | null; status: 'unavailable' | 'has_vacancies' | 'no_vacancies'; partial?: boolean }[];
    nextOffset: number | null;
    companyLookup?: CompanyLookup;
    lookupSource?: { name: string; careersUrl: string | null; checkedAt: string | null };
    checks?: Record<string, { status: 'ready'; match: MatchResult; jobRevision: string } | { status: 'stale' }>;
    historyUnavailable?: boolean;
}
export async function searchJobs(input: FeedIntent & {
    offset: number;
    query?: string;
    mode?: 'company';
    employerId?: string;
    discoverAnother?: boolean;
    officialUrl?: string;
    recheckAt?: string;
    followedOnly: boolean;
    maxAgeDays?: number;
    activeCV?: { id: string; text: string; language: 'ar' | 'en' };
}, signal: AbortSignal): Promise<JobSearchPage> {
    const revision = getPrivateSessionRevision();
    const { data } = await supabase.auth.getSession();
    assertPrivateSession(revision, data.session?.user?.id ?? null);
    if (!data.session)
        throw Object.assign(new Error('Sign in to search jobs'), { status: 401 });
    const { activeCV, ...filters } = input;
    const cv = activeCV && { id: activeCV.id, revision: await fingerprintText(activeCV.text.trim()), language: activeCV.language };
    const response = await fetch('/.netlify/functions/job-search', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` }, body: JSON.stringify({ ...filters, cv }), signal: AbortSignal.any([signal, AbortSignal.timeout(input.mode === 'company' ? 22_000 : 15_000)]) });
    const result = await response.json();
    assertPrivateSession(revision, data.session.user.id);
    if (!response.ok)
        throw Object.assign(new Error(result.message ?? 'Could not search jobs'), { status: response.status });
    if (!Array.isArray(result?.postings) || !Array.isArray(result?.companies))
        throw new Error('Could not read search results');
    return result;
}
