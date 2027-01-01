import type { SupabaseClient } from '@supabase/supabase-js';

const columns = 'id,company_id,title,location,apply_url,posted_at,publication_kind,publication_precision,first_seen_at,last_seen_at';
const pageSize = 500;
const concurrency = 4;

/** Read one ordered batch at a time so even large catalogues have bounded in-flight work. */
export async function* cataloguePostingBatches(db: SupabaseClient, ids: string[], maxAgeDays?: number) {
    if (!ids.length) return;

    // withinAgeWindow still decides eligibility. Its multi-day age is rounded
    // down, and an undated posting must never be filtered by first_seen_at.
    const days = maxAgeDays === 1 ? 1 : Math.floor(maxAgeDays ?? 0) + 1;
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    async function read(offset: number) {
        const query = db.from('job_postings').select(columns, offset === 0 ? { count: 'exact' } : {})
            .in('company_id', ids).is('closed_at', null);
        if (maxAgeDays === 1) query.gte('posted_at', cutoff);
        else if (maxAgeDays !== undefined)
            query.or(`publication_kind.eq.unknown,posted_at.is.null,posted_at.gte.${cutoff}`);
        const result = await query.order('id').range(offset, offset + pageSize - 1);
        if (result.error) throw result.error;
        return result;
    }

    const { data, count } = await read(0);
    yield data;
    // If the server omits the count, keep the original sequential stop rule.
    if (!Number.isSafeInteger(count) || count < data.length) {
        let rows = data;
        for (let offset = pageSize; rows.length === pageSize; offset += pageSize) {
            rows = (await read(offset)).data;
            yield rows;
        }
        return;
    }
    if (data.length < Math.min(count, pageSize)) throw new Error('Incomplete catalogue page');
    for (let start = pageSize; start < count; start += concurrency * pageSize) {
        const batch = [];
        for (let offset = start; offset < count && batch.length < concurrency; offset += pageSize)
            batch.push(read(offset));
        const pages = await Promise.all(batch);
        for (const [index, page] of pages.entries()) {
            const remaining = count - (start + index * pageSize);
            // Separate reads do not share a snapshot. Fail on visible drift instead of returning a partial page.
            if (page.data.length !== Math.min(pageSize, remaining)) throw new Error('Catalogue page size changed');
            yield page.data;
        }
    }
}
