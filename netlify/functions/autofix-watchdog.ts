import type { Config } from '@netlify/functions';
import { Redis } from '@upstash/redis';
import { z } from 'zod';

export const config: Config = { schedule: '49 * * * *' };
const staleMs = 3 * 3600000;
const runs = z.object({ workflow_runs: z.array(z.object({
  id: z.number().int().positive(), created_at: z.iso.datetime(), updated_at: z.iso.datetime(),
})) });

type Run = z.infer<typeof runs>['workflow_runs'][number];

export function stalled(run: { created_at: string }, now: number) {
  return now - Date.parse(run.created_at) >= staleMs;
}

export function heartbeatMissing(lastSuccess: string | undefined, now: number) {
  return !lastSuccess || now - Date.parse(lastSuccess) >= staleMs;
}

export default async function watchdog() {
  if (process.env.AUTOFIX_ENABLED !== 'true') return;
  const { AUTOFIX_REPOSITORY: repo, AUTOFIX_DISPATCH_TOKEN: github,
    AUTOFIX_TELEGRAM_TOKEN: telegram, AUTOFIX_TELEGRAM_CHAT: chat,
    UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = process.env;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !github || !telegram || !chat || !url || !token) {
    throw new Error('Auto-fix watchdog configuration is incomplete');
  }
  const redis = new Redis({ url, token, signal: () => AbortSignal.timeout(3000) });
  const prefix = `watheq:autofix:monitor:${repo}`;
  async function alert(key: string, message: string, expires?: number) {
    const claim = expires
      ? await redis.set(key, 'sent', { nx: true, ex: expires })
      : await redis.set(key, 'sent', { nx: true });
    if (!claim) return;
    try {
      const response = await fetch(`https://api.telegram.org/bot${telegram}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text: message, link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok || !z.object({ ok: z.literal(true) }).safeParse(await response.json()).success) throw new Error('delivery_failed');
      console.info(JSON.stringify({ workflow: 'autofix_watchdog', outcome: 'alert_sent', key }));
    } catch {
      await redis.del(key);
      throw new Error('Auto-fix watchdog Telegram delivery failed');
    }
  }
  async function read(workflow: string, query: string) {
    const response = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?${query}`, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${github}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('github_run_lookup_failed');
    return runs.parse(await response.json()).workflow_runs;
  }
  const heartbeatKey = `${prefix}:heartbeat`;
  let latest: Run[];
  let active: Run[][];
  try {
    [latest, ...active] = await Promise.all([
      read('autofix-heartbeat.yml', 'status=success&branch=main&per_page=1'),
      ...['queued', 'in_progress', 'waiting', 'pending'].map(status =>
        read('autofix.yml', `status=${status}&branch=main&per_page=100`)),
    ]);
    await redis.del(`${prefix}:unreachable`);
  } catch {
    await alert(`${prefix}:unreachable`, 'Watheq auto-fix watchdog could not read GitHub Actions. Check the dispatch credential and workflow installation.');
    return;
  }
  const now = Date.now();
  // Give an installation three hours to publish its first successful check.
  if (!latest.length) {
    await redis.set(`${prefix}:first-check`, now, { nx: true });
  }
  const first = await redis.get<number>(`${prefix}:first-check`) ?? now;
  if (heartbeatMissing(latest[0]?.updated_at, now) && (latest.length > 0 || now - first >= staleMs)) {
    await alert(heartbeatKey, 'Watheq auto-fix has not recorded a successful intake heartbeat for three hours. Check the heartbeat run and Netlify configuration.');
  } else if (latest.length > 0) await redis.del(heartbeatKey);
  for (const run of new Map(active.flat().map(run => [run.id, run] as const)).values()) {
    if (stalled(run, now)) {
      await alert(`${prefix}:stalled:${run.id}`, `Watheq auto-fix run is still waiting or running after three hours. https://github.com/${repo}/actions/runs/${run.id}`, 7 * 86400);
    }
  }
}
