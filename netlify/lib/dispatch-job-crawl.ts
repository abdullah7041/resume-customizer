import { jobRuntime } from './job-runtime.js';
import { summarizeErrorForLog } from './sentry.js';

type CrawlHandoff = 'accepted' | 'rejected' | 'uncertain';

export async function dispatchCrawl(companyIds: string[], rawUrl?: string): Promise<boolean> {
  return await sendCrawl(companyIds, rawUrl) === 'accepted';
}

export async function sendCrawl(companyIds: string[], rawUrl?: string, timeoutMs = 8000): Promise<CrawlHandoff> {
  if (companyIds.length === 0) return 'rejected';

  const secret = process.env.JOB_CRAWL_SECRET;
  const siteUrl = jobRuntime(rawUrl).origin;
  if (!secret || !siteUrl) return 'rejected';

  try {
    const response = await fetch(`${siteUrl}/.netlify/functions/crawl-jobs-background`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-watheq-crawl-secret': secret },
      body: JSON.stringify({ companyIds }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    return response.ok ? 'accepted' : response.status < 500 ? 'rejected' : 'uncertain';
  } catch (error) {
    console.warn('[JobCrawl] Handoff failed:', summarizeErrorForLog(error));
    return 'uncertain';
  }
}
