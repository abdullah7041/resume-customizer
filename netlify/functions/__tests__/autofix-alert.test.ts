import { createHash, createHmac } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { handler, incidentInputs } from '../autofix-alert.js';

const event = { project: 18, issue_id: '123', release: 'b'.repeat(40), message: 'private CV',
  tags: [['environment','production'],['watheq.origin','browser'],['watheq.outcome','pdf_raster_only']] };
const send = async (data = event, signed = true) => {
  if (process.env.AUTOFIX_ENABLED === undefined) vi.stubEnv('AUTOFIX_ENABLED','true');
  vi.stubEnv('AUTOFIX_SENTRY_SECRET','secret'); vi.stubEnv('AUTOFIX_SENTRY_PROJECT','18');
  vi.stubEnv('AUTOFIX_DISPATCH_TOKEN','dispatch'); vi.stubEnv('AUTOFIX_REPOSITORY','owner/repo');
  const body = Buffer.from(JSON.stringify({action:'triggered',data:{event:data}}));
  return handler({httpMethod:'POST',body:body.toString('base64'),isBase64Encoded:true,headers:{
    'sentry-hook-resource':'event_alert', 'sentry-hook-signature':createHmac('sha256','secret')
      .update(signed ? body : 'different').digest('hex') }} as never, {} as never, () => {});
};
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it('forwards only a digest and line for a mapped source frame', () => {
  const frame = { filename: 'app:///src/services/api.js', lineno: 42, vars: { raw: 'private' } };
  const inputs = incidentInputs({ action:'triggered', data:{ event:{ ...event, exception:{
    values:[{ stacktrace:{ frames:[frame] } }] },
    tags:[['environment','production'],['watheq.origin','user-function'],['watheq.function','ai-match']] } } }, '18');
  expect(inputs?.location).toBe(createHash('sha256').update('src/services/api.js').digest('hex') + ':42');
  expect(inputs?.signal).toBe('ai-match');
  expect(JSON.stringify(inputs)).not.toContain('private');
});
it('dispatches only fixed technical fields for an authenticated production user event', async () => {
  const fetch = vi.fn().mockResolvedValue({ok:true}); vi.stubGlobal('fetch',fetch);
  expect(await send()).toMatchObject({statusCode:202});
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ref:'main',inputs:{
    issue:'123',release:event.release,signal:'pdf_raster_only',kind:'Error',location:'none'}});
});
it('rejects invalid signatures, foreign projects, previews and scheduled failures', async () => {
  const fetch = vi.fn(); vi.stubGlobal('fetch',fetch);
  expect(await send(event,false)).toMatchObject({statusCode:401});
  for (const other of [{...event,project:20},{...event,environment:'deploy-preview'},
    {...event,tags:[['environment','production'],['watheq.function','cron-job-alerts']]}]) {
    expect(await send(other)).toMatchObject({statusCode:204});
  }
  expect(fetch).not.toHaveBeenCalled();
});
it('retains Sentry retry semantics when dispatch fails', async () => {
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false}));
  expect(await send()).toMatchObject({statusCode:503});
});

it('does not dispatch when the kill switch is off', async () => {
  vi.stubEnv('AUTOFIX_ENABLED', 'false');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(await send()).toMatchObject({statusCode:204});
  expect(fetch).not.toHaveBeenCalled();
});

it('reports authenticated workflow read health without dispatching', async () => {
  const probe = 'x'.repeat(40);
  const config = { AUTOFIX_ENABLED: 'true', AUTOFIX_PROBE_TOKEN: probe, AUTOFIX_SENTRY_PROJECT: '18',
    AUTOFIX_SENTRY_SECRET: 'fixture', AUTOFIX_DISPATCH_TOKEN: 'fixture', AUTOFIX_REPOSITORY: 'fixture/test' };
  for (const [key, value] of Object.entries(config)) vi.stubEnv(key, value);
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  const get = (token = probe) => handler({httpMethod:'GET', headers:{'x-watheq-autofix-probe':token}} as never, {} as never, () => {});
  expect(await get('invalid')).toEqual({statusCode:404, body:''});
  for (const [flag, code, reason] of [['false',423,'disabled'], ['',503,'intake_configuration']] as const) {
    vi.stubEnv('AUTOFIX_ENABLED', flag);
    expect(await get()).toMatchObject({statusCode:code, headers:{'x-watheq-intake':reason}});
  }
  expect(request).not.toHaveBeenCalled();
  vi.stubEnv('AUTOFIX_ENABLED','true');
  for (const project of ['not-a-project', '123456789012345678901']) {
    vi.stubEnv('AUTOFIX_SENTRY_PROJECT', project);
    expect(await get()).toMatchObject({statusCode:503, headers:{'x-watheq-intake':'intake_configuration'}});
  }
  expect(request).not.toHaveBeenCalled();
  vi.stubEnv('AUTOFIX_SENTRY_PROJECT', '18');
  for (const [status, reason] of [[200,'workflow_readable'],[403,'workflow_access'],[404,'workflow_access'],
    [429,'github_unavailable'],[502,'github_unavailable']] as const) {
    request.mockResolvedValueOnce(status === 200 ? Response.json({state:'active'}) : new Response(null,{status}));
    expect(await get()).toMatchObject({statusCode:status === 200 ? 200 : 503, headers:{'x-watheq-intake':reason}});
  }
  for (const state of ['disabled_manually', 'disabled_inactivity', 'disabled_fork']) {
    request.mockResolvedValueOnce(Response.json({state}));
    expect(await get()).toMatchObject({statusCode:423, headers:{'x-watheq-intake':'workflow_disabled'}});
  }
  request.mockResolvedValueOnce(Response.json({}));
  expect(await get()).toMatchObject({statusCode:503, headers:{'x-watheq-intake':'workflow_access'}});
  request.mockRejectedValueOnce(new Error('offline'));
  expect(await get()).toMatchObject({statusCode:503, headers:{'x-watheq-intake':'github_unavailable'}});
  for (const [url, options] of request.mock.calls) {
    expect(url).toBe('https://api.github.com/repos/fixture/test/actions/workflows/autofix.yml');
    expect(options.method ?? 'GET').toBe('GET');
  }
});
