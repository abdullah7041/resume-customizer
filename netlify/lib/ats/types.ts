// Shared shapes for the ATS readers. Every provider normalizes to `RawPosting`
// so the crawler and the probe never branch on source.

export type AtsSource =
  | 'greenhouse'
  | 'ashby'
  | 'workable'
  | 'lever'
  | 'pinpoint'
  | 'workday'
  | 'jsonld';

export interface RawPosting {
  externalId: string;
  title: string;
  location: string;
  applyUrl: string;
  /** ISO date, or null when the board publishes none (Pinpoint, Workday). */
  postedAt: string | null;
  publicationKind?: 'published' | 'unknown';
  publicationPrecision?: 'timestamp' | 'date' | 'unknown';
  /** Empty when the board does not ship it in the list payload — fetched lazily. */
  description: string;
}

/**
 * The result of reading one board.
 *
 * `ok` means the fetch explicitly succeeded: HTTP 200 and a parsed payload. It is
 * successful; a board can also return a partial list. Closure reconciliation
 * requires an explicit completeListing signal.
 */
export interface FetchOutcome {
  ok: boolean;
  status: number | null;
  postings: RawPosting[];
  error?: string;
  retryAt?: string;
  /** Every public vacancy on the unfiltered board was accounted for. */
  completeListing?: boolean;
}

export interface CompanyRef {
  source: AtsSource;
  /** Provider-specific handle. Workday packs `tenant:host:site`; jsonld uses the careers URL. */
  token: string;
  name?: string;
}

export interface ProbeResult {
  found: boolean;
  count: number;
}

export interface AtsProvider {
  source: AtsSource;
  /** Reject anything that cannot be a token for this provider before it reaches a URL. */
  isValidToken(token: string): boolean;
  fetchPostings(ref: CompanyRef): Promise<FetchOutcome>;
  probe(token: string): Promise<ProbeResult>;
  /** Only for providers whose list payload omits descriptions. */
  fetchDescription?(ref: CompanyRef, posting: RawPosting): Promise<string>;
}
