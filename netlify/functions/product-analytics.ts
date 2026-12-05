import { z } from 'zod';
import deploy from '../lib/deploy-context.json';
import { funnelErrors, funnelEvents, maxFunnelDurationMs } from '../../src/types/productAnalytics.js';

const eventSchema = z.object({
  event: z.enum(funnelEvents),
  flow_id: z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
  outcome: z.enum(['success', 'failure']),
  locale: z.enum(['ar', 'en']),
  duration_ms: z.number().int().min(0).max(maxFunnelDurationMs),
  error_code: z.enum(funnelErrors).optional(),
}).strict().refine(event => (event.outcome === 'failure') === Boolean(event.error_code));

const captureHosts = { eu: 'https://eu.i.posthog.com', us: 'https://us.i.posthog.com' };

export default async function captureProductAnalytics(request: Request): Promise<Response> {
  const key = process.env.POSTHOG_PREVIEW_PROJECT_KEY;
  const region = process.env.POSTHOG_PREVIEW_REGION;
  if (deploy.context !== 'deploy-preview' || process.env.CONTEXT === 'production'
    || process.env.POSTHOG_PREVIEW_ENABLED !== 'true' || !key?.startsWith('phc_')
    || (region !== 'eu' && region !== 'us')) return new Response(null, { status: 404 });
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  if (request.headers.get('sec-fetch-site') !== 'same-origin') return new Response(null, { status: 403 });
  if (request.headers.get('sec-gpc') === '1' || request.headers.get('dnt') === '1') {
    return new Response(null, { status: 204 });
  }
  if (request.headers.get('content-type') !== 'application/json') return new Response(null, { status: 415 });

  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > 512) return new Response(null, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const result = eventSchema.safeParse(body);
  if (!result.success) return new Response(null, { status: 400 });

  const { event, flow_id, outcome, locale, duration_ms, error_code } = result.data;
  const release = /^[a-f0-9]{40}$/.test(deploy.commit ?? '') ? deploy.commit : 'unknown';
  const deadline = AbortSignal.timeout(6000);
  try {
    const response = await fetch(captureHosts[region] + '/i/v0/e/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: deadline,
      body: JSON.stringify({
        api_key: key,
        event,
        distinct_id: flow_id,
        properties: {
          outcome, locale, duration_ms, release,
          ...(error_code ? { error_code } : {}),
          $process_person_profile: false,
          $geoip_disable: true,
        },
      }),
    });
    return new Response(null, { status: response.ok ? 204 : 502 });
  } catch {
    return new Response(null, { status: deadline.aborted ? 504 : 502 });
  }
}
