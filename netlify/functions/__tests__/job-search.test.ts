import { beforeEach, expect, it, vi } from 'vitest';
import type { HandlerEvent, HandlerContext, HandlerResponse } from '@netlify/functions';
const mocks = vi.hoisted(() => ({ user:vi.fn(), from:vi.fn(), rpc: vi.fn(), handoff:vi.fn(), companies:[] as Record<string,unknown>[], jobs:[] as Record<string,unknown>[] }));
vi.mock('../../lib/rate-limiter.js',()=>({withRateLimit:(_key:string,handler:unknown)=>handler}));
vi.mock('../../lib/sentry.js',()=>({initSentry:vi.fn(),captureError:vi.fn()}));
vi.mock('../../lib/supabase-client.js',()=>({getSupabaseClient:()=>({auth:{getUser:mocks.user},from:mocks.from,rpc:mocks.rpc})}));
vi.mock('../../lib/dispatch-job-crawl.js',()=>({sendCrawl:mocks.handoff}));
import { handler } from '../job-search.js';
const invoke = async(body:unknown) => await handler({httpMethod:'POST',rawUrl:'https://example.test/.netlify/functions/job-search',headers:{authorization:'Bearer fixture'},body:JSON.stringify(body)} as unknown as HandlerEvent,{} as HandlerContext,()=>{}) as HandlerResponse;
beforeEach(()=>{
 vi.clearAllMocks();vi.stubEnv('JOB_CATALOGUE_ENABLED','true');
 mocks.user.mockResolvedValue({data:{user:{id:'user'}},error:null});
 mocks.companies=[{id:'company',display_name:'Example',company_category:'unclassified'}];
 mocks.jobs=[{id:'job',company_id:'company',title:'AI Engineer',location:'Riyadh',apply_url:'https://example.test/apply',posted_at:null,first_seen_at:'2026-11-16T00:00:00Z'}];
 mocks.from.mockImplementation((table:string)=>{
  const data=table==='ats_companies'?mocks.companies:table==='job_postings'?mocks.jobs:[];
  const result={data,error:null};const chain:Record<string,unknown>={then:(resolve:(value:unknown)=>unknown)=>resolve(result)};
  for(const method of ['select','eq','in','is','order','range'])chain[method]=()=>chain;
  return chain;
 });
});
it('returns audited employer categories and evidence before the owner migration is applied',async()=>{
 mocks.companies=[{id:'salla',source:'workable',token:'salla',display_name:'Salla',company_category:'unclassified',sector:null}];
 const result=await invoke({targetRoles:[]});
 expect(result.statusCode).toBe(200);
 expect(JSON.parse(result.body!).companies).toEqual([expect.objectContaining({company_category:'scaleup',sector:'E-commerce software',followed:false,classification_source:'https://salla.com/en/ai-info',category_evidence:expect.objectContaining({verifiedAt:'2026-11-17'})})]);
});
it('returns catalogue jobs to authenticated users without follows and excludes descriptions',async()=>{
 const result=await invoke({targetRoles:['AI Engineer']});
 expect(result.statusCode).toBe(200);
 expect(JSON.parse(result.body!).postings).toEqual([expect.objectContaining({id:'job',companyName:'Example'})]);
 expect(JSON.parse(result.body!).postings[0]).not.toHaveProperty('description');
});
it('rejects missing authentication before reading the catalogue',async()=>{
 mocks.user.mockResolvedValue({data:{user:null},error:null});
 expect((await invoke({targetRoles:['AI Engineer']})).statusCode).toBe(401);
 expect(mocks.from).not.toHaveBeenCalled();
});
it('restores only the authenticated owner and visible posting IDs; a changed input hides the previous match', async () => {
 const cv = { id: 'library-cv', revision: 'a'.repeat(64), language: 'ar' };
 mocks.rpc.mockResolvedValueOnce({ data: [{ posting_id: 'job', job_revision: 'current', match: { score: 77 } }] });
 const lookup = () => invoke({ targetRoles: ['AI Engineer'], cv, userId: 'someone-else' });
 expect(JSON.parse((await lookup()).body!).checks.job).toEqual({ status: 'ready', match: { score: 77 }, jobRevision: 'current' });
 expect(mocks.rpc).toHaveBeenCalledWith('read_feed_checks', { p_user: 'user', p_postings: ['job'],
   p_resume: cv.id, p_revision: cv.revision, p_language: 'ar', p_contract: 'feed-match-v2' });
 mocks.rpc.mockResolvedValueOnce({ data: [{ posting_id: 'job', job_revision: null, match: null }] });
 expect(JSON.parse((await lookup()).body!).checks.job).toEqual({ status: 'stale' });
});
it('rejects invalid page sizes and returns an unavailable status while rollout is disabled',async()=>{
 expect((await invoke({targetRoles:['AI Engineer'],limit:500})).statusCode).toBe(400);
 vi.stubEnv('JOB_CATALOGUE_ENABLED','false');
 expect((await invoke({targetRoles:['AI Engineer']})).statusCode).toBe(503);
});

it('distinguishes successful empty, filtered, and unavailable employer results', async () => {
 const company = { id: 'company', display_name: 'Elm', source: 'jsonld', token: 'https://career.elm.sa/search/?q=',
   careers_url: 'https://career.elm.sa/', last_status: 'ok', last_fetched_at: new Date().toISOString(), last_listing_complete: true };
 mocks.companies = [company];
 const search = () => invoke({ targetRoles: [], query: 'علم', followedOnly: true });
 expect(JSON.parse((await search()).body!).employerMatches[0].status).toBe('has_vacancies');
 mocks.companies = [{ ...company, last_status: 'failed' }];
 expect(JSON.parse((await search()).body!).employerMatches[0].status).toBe('unavailable');
 mocks.companies = [{ ...company, id: 'empty' }];
 expect(JSON.parse((await search()).body!).employerMatches[0].status).toBe('no_vacancies');
});

it('does not attempt discovery from ordinary title search', async () => {
 const response = await invoke({targetRoles:[], query:'Unknown Saudi Employer'});
 expect(response.statusCode).toBe(200);
 expect(JSON.parse(response.body!).companyLookup).toBeUndefined();
 expect(mocks.rpc).not.toHaveBeenCalled();
});

it('offers a choice when a company query matches multiple employers', async () => {
 mocks.companies = [
  {id:'co-one', display_name:'Palm Foods', careers_url:'https://palm.test/careers'},
  {id:'co-two', display_name:'Palm Logistics', careers_url:'https://palmlogistics.test/jobs'},
 ];
 mocks.rpc.mockResolvedValueOnce({data:[],error:null});
 const response = await invoke({targetRoles:[], query:'Palm', mode:'company'});
 expect(response.statusCode).toBe(200);
 expect(JSON.parse(response.body!)).toMatchObject({postings:[], companyLookup:{
  status:'choose', choices:[{id:'co-one',domain:'palm.test'},{id:'co-two',domain:'palmlogistics.test'}],
 }});
});

it.each([undefined, 'company'])('labels a complete empty Saudi listing differently from an incomplete one in mode %s', async mode => {
 const company = {id:'empty',display_name:'Palm Logistics',source:'jsonld',last_status:'ok',last_success_at:new Date().toISOString()};
 mocks.rpc.mockResolvedValue({data:[],error:null});
 mocks.companies = [{...company,last_listing_complete:false}];
 const run = () => invoke({targetRoles:[],query:'Palm Logistics',mode});
 expect(JSON.parse((await run()).body!).employerMatches[0].status).toBe('unavailable');
 mocks.companies = [{...company,last_listing_complete:true}];
 expect(JSON.parse((await run()).body!).employerMatches[0].status).toBe('no_vacancies');
});

it.each([
 ['Graduate Program', 'Riyadh', 'junior', 'has_vacancies', 1],
 ['Head of Sales', 'Riyadh', 'manager', 'has_vacancies', 1],
 ['Graduate Program', 'Riyadh', 'senior', 'has_vacancies', 0],
 ['Engineer', 'Bangkok, Thailand', 'senior', 'no_vacancies', 0],
 ['Engineer', '2 Locations', 'senior', 'unavailable', 0],
 ['Engineer', 'Riyadh, SA', 'senior', 'has_vacancies', 1],
])('reports %s in %s for %s as %s', async (title, location, seniority, status, count) => {
 mocks.companies = [{id:'company',display_name:'Example',last_status:'ok',last_success_at:new Date().toISOString(),last_listing_complete:true}];
 mocks.jobs = [{...mocks.jobs[0], title, location}];
 mocks.rpc.mockResolvedValue({data:[],error:null});
 const page = JSON.parse((await invoke({targetRoles:[],query:'Example',mode:'company',seniority})).body!);
 expect(page.postings).toHaveLength(count);
 expect(page.employerMatches[0].status).toBe(status);
});

it('uses a verified company outside the catalogue and preserves filters', async () => {
 const company = {id:'company',display_name:'Palm Foods',source:'greenhouse',token:'palm-foods',
  company_search_names:['palm foods','اغذيه النخيل'],last_status:'ok',last_success_at:new Date().toISOString(),
  last_listing_complete:true,careers_url:'https://palm.example/careers'};
 mocks.companies = [];
 mocks.rpc.mockResolvedValue({data:[company],error:null});
 const result = () => invoke({targetRoles:['Accountant'],query:'أغذية النخيل',mode:'company'});
 const page = JSON.parse((await result()).body!);
 expect(page.postings).toEqual([expect.objectContaining({title:'AI Engineer',companyName:'Palm Foods'})]);
 expect(page.employerMatches[0].status).toBe('has_vacancies');
 const filtered = JSON.parse((await invoke({targetRoles:[],query:'Palm',mode:'company',followedOnly:true})).body!);
 expect(filtered.postings).toEqual([]);
 expect(filtered.employerMatches[0].status).toBe('has_vacancies');
});

it.each([
 ['rejected','unavailable',true],
 ['uncertain','checking',false],
])('handles a %s crawler handoff without releasing another worker’s claim', async (handoff, status, release) => {
 vi.stubEnv('URL','https://example.test');
 vi.stubEnv('JOB_CRAWL_SECRET','fixture');
 const company = {id:'company',display_name:'Palm Foods',last_status:'pending',careers_url:'https://palm.example/careers'};
 const update = vi.fn();
 const eq = vi.fn();
 const registry = {then:(resolve:(response:unknown)=>unknown)=>resolve({data:[company],error:null})};
 const builder = {eq,update,select:()=>builder,is:()=>builder,or:()=>builder,
  maybeSingle:async()=>({data:{id:'company'},error:null}),then:registry.then};
 update.mockReturnValue(builder);
 eq.mockReturnValue(builder);
 const defaultFrom = mocks.from.getMockImplementation()!;
 mocks.from.mockImplementation((table:string)=>table === 'ats_companies' ? builder : defaultFrom(table));
 mocks.rpc.mockResolvedValue({data:[],error:null});
 mocks.handoff.mockResolvedValue(handoff);
 try {
  const result = await invoke({targetRoles:[],query:'Palm Foods',mode:'company'});
  expect(JSON.parse(result.body!)).toMatchObject({companyLookup:{status},lookupSource:{careersUrl:company.careers_url}});
  expect(update).toHaveBeenCalledTimes(release ? 2 : 1);
  if (release) {
   const lease = update.mock.calls[0][0].crawl_lease_until;
   expect(update).toHaveBeenLastCalledWith({crawl_lease_until:null});
   expect(eq).toHaveBeenLastCalledWith('crawl_lease_until',lease);
  }
 } finally {
  vi.unstubAllEnvs();
 }
});
