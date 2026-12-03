// One HTTP helper for every ATS reader. Nothing here throws: a failure is a
// FetchOutcome with ok:false, because the crawler must be able to tell "the board
// said nothing" apart from "the board could not be reached".

import type { FetchOutcome, RawPosting } from './types.js';

export function readUnpaginatedListing(rows: RawPosting[], expected = rows.length): FetchOutcome {
  const valid = new Map<string, RawPosting>();
  for (const posting of rows) {
    if (posting.externalId && posting.title && /^https:\/\//i.test(posting.applyUrl)) {
      valid.set(posting.externalId, posting);
    }
  }
  return { ok: true, status: 200, postings: [...valid.values()], completeListing: valid.size === rows.length && valid.size === expected };
}

const DEFAULT_TIMEOUT_MS = 12000;
const MAX_BYTES = 4 * 1024 * 1024;
const RETRY_DELAY_MS = 800;

/** Only the request options these readers actually set — avoids depending on DOM lib types. */
interface RequestOptions {
  method: 'GET' | 'POST';
  body?: string;
  headers?: Record<string, string>;
}

export interface JsonResponse {
  ok: boolean;
  status: number | null;
  body: unknown;
  error?: string;
  retryAt?: string;
}

async function request(url: string, init: RequestOptions, timeoutMs: number): Promise<JsonResponse> {
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json', 'user-agent': 'WatheqJobFeed/1.0', ...init.headers },
      redirect: 'follow',
    });

    if (response.status !== 200) {
      const retry = response.headers?.get('retry-after');
      const retryTime = retry && /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : retry ? Date.parse(retry) : NaN;
      const retryAt = (response.status === 429 || (response.status === 503 && retry))
        ? new Date(Number.isFinite(retryTime) && Math.abs(retryTime) < 8640000000000000
          ? Math.max(Date.now() + 1000, retryTime) : Date.now() + 3600000).toISOString()
        : undefined;
      return { ok: false, status: response.status, body: null, error: `HTTP ${response.status}`, ...(retryAt ? { retryAt } : {}) };
    }

    const text = await response.text();
    if (text.length > MAX_BYTES) {
      return { ok: false, status: response.status, body: null, error: 'payload too large' };
    }

    try {
      return { ok: true, status: 200, body: JSON.parse(text) };
    } catch {
      return { ok: false, status: 200, body: null, error: 'non-JSON response' };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'request failed';
    return { ok: false, status: null, body: null, error: message };
  }
}

/**
 * A transient failure is worth exactly one more try.
 *
 * A live crawl saw Salla time out once and lose its whole daily refresh, while the
 * same board answered in about a second on the next three attempts. Only network
 * and 5xx failures are retried — a 404 is an answer, and retrying it just doubles
 * the load on a board that already said no.
 */
function isTransient(response: JsonResponse): boolean {
  if (response.ok || response.retryAt) return false;
  if (response.status === null) return true;
  return response.status >= 500;
}

async function withRetry(attempt: () => Promise<JsonResponse>): Promise<JsonResponse> {
  const first = await attempt();
  if (!isTransient(first)) return first;

  await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
  return attempt();
}

export function getJson(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<JsonResponse> {
  return withRetry(() => request(url, { method: 'GET' }, timeoutMs));
}

export function postJson(
  url: string,
  payload: unknown,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<JsonResponse> {
  return withRetry(() =>
    request(
      url,
      { method: 'POST', body: JSON.stringify(payload), headers: { 'content-type': 'application/json' } },
      timeoutMs,
    ),
  );
}

/** Text out of an HTML fragment, with block boundaries preserved as newlines. */
export function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Bound stored JD text — enough for matching, not a mirror of the whole posting. */
export const JD_MAX_CHARS = 12000;

export function boundDescription(text: string): string {
  return text.slice(0, JD_MAX_CHARS);
}

/**
 * The shared token guard. A token is interpolated straight into provider URL
 * templates (`https://{token}.pinpointhq.com/...`), so anything that is not a
 * plain handle never reaches a fetcher.
 */
export function isPlainToken(token: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(token);
}
