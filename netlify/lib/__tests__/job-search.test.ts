import { expect, it } from 'vitest';
import { classifyEmployer, employerPostingLocation, searchPostings } from '../job-search.js';
import classifications from '../../../src/lib/jobs/employer-classifications.json';
import verifiedEmployers from '../../../research/job-catalogue-verified-2026-11-16.json';
import type { FeedPosting } from '../../../src/lib/jobs/types.js';

it.each([
 ['Riyadh, SA', 'Analyst', 'saudi'],
 ['جِدَّة', 'Analyst', 'saudi'],
 ['Al-Ula', 'Analyst', 'saudi'],
 ['K.S.A.', 'Analyst', 'saudi'],
 ['USA', 'Analyst', 'unknown'],
 ['SaudiX', 'Analyst', 'unknown'],
 ['Dubai-based', 'Analyst', 'foreign'],
 ['United Arab Emirates', 'Analyst', 'foreign'],
 ['دُبَي', 'Analyst', 'foreign'],
 ['Dubai / Riyadh', 'Analyst', 'saudi'],
 ['Riyadh', 'Based in Dubai', 'unknown'],
 ['Riyadh', 'Based in Riyadh', 'saudi'],
 ['Riyadh', 'Relocate to Riyadh', 'unknown'],
 ['2 Locations', 'Analyst', 'unknown'],
 ['---', 'Analyst', 'unknown'],
])('classifies %s with title %s as %s', (location, title, expected) => {
 expect(employerPostingLocation({ location, title } as FeedPosting)).toBe(expected);
});

it('keeps employer location preferences separate across repeated searches', () => {
 const rows = ['Al-Ula', 'Jeddah', 'Al-Ula'].map((location, i) => ({
  id: String(i), companyId: 'a', title: 'Analyst', location, firstSeenAt: '2026-11-16', postedAt: null,
 } as FeedPosting));
 const find = (locations: string[]) => searchPostings(rows, { targetRoles: [], locations },
  { employerId: 'a', offset: 0, limit: 10 }).postings.map(row => row.id);
 expect(find(['Al Ula'])).toEqual(['0', '2']);
 expect(find(['Jeddah'])).toEqual(['1']);
 expect(find(['---'])).toEqual([]);
 expect(find(['Al Ula'])).toEqual(['0', '2']);
});
it('filters and ranks before pagination, without requiring a follow', () => {
 const rows = ['Risk Engineer', 'AI Engineer', 'AI Product Engineer'].map((title, i) => ({id: String(i), title, location:'Riyadh', firstSeenAt:'2026-11-16T00:00:00Z', postedAt:null} as FeedPosting));
 const first = searchPostings(rows, {targetRoles:['AI Product Engineer']}, {offset:0, limit:1});
 expect(first.postings.map(p=>p.id)).toEqual(['2']);
 expect(first.nextOffset).toBe(1);
 const second = searchPostings(rows, {targetRoles:['AI Product Engineer']}, {offset:1, limit:1});
 expect(second.postings.map(p=>p.id)).toEqual(['1']);
 expect(second.nextOffset).toBeNull();
});

function posting(id: string, title: string, overrides: Partial<FeedPosting> = {}): FeedPosting {
 return { id, title, companyId: 'other', companyName: 'Other', location: 'Riyadh',
  firstSeenAt: '2026-11-16', postedAt: null, applyUrl: 'https://example.invalid/' + id, ...overrides };
}

it('filters each role separately but uses all unique terms to rank mixed-language matches', () => {
 const rows = [
  posting('a', 'Engineer'),
  posting('b', 'AI Researcher', { postedAt: '2026-11-17' }),
  posting('c', 'محلل بيانات'),
  posting('d', 'AI Engineer'),
  posting('e', 'AI Engineer', { location: 'Dubai' }),
  posting('f', 'AI Engineer', { postedAt: '2026-11-18' }),
  posting('g', 'Junior AI Engineer'),
 ];
 const result = searchPostings(rows, { targetRoles: ['Unrelated'] },
  { offset: 0, limit: 10, query: 'AI Engineer، محلل بيانات, AI Engineer' });
 expect(result).toEqual({ postings: [rows[5], rows[2], rows[3], rows[1]], nextOffset: null });
 expect(result.postings[0]).toBe(rows[5]);
 expect(Object.keys(result.postings[0]).sort()).toEqual(Object.keys(posting('', '')).sort());
});

it('ranks partial employer and role results together before removing duplicate URLs and paging', () => {
 const companies = [{ id: 'company', display_name: 'Data Labs', source: 'example', token: 'labs' }];
 const rows = [
  posting('a', 'Designer', { companyId: 'company', applyUrl: 'https://example.invalid/same' }),
  posting('b', 'Data Analyst', { applyUrl: 'https://example.invalid/same' }),
  posting('c', 'Accountant', { companyId: 'company' }),
  posting('d', 'Designer'),
 ];
 const page = { query: 'Data', companies, offset: 0, limit: 1 };
 expect(searchPostings(rows, { targetRoles: [] }, page)).toEqual({ postings: [rows[1]], nextOffset: 1 });
 expect(searchPostings(rows, { targetRoles: [] }, { ...page, offset: 1 }))
  .toEqual({ postings: [rows[2]], nextOffset: null });
});

it('orders explicit employer results by date then ID, regardless of target roles', () => {
 const rows = [posting('b', 'Data Engineer'), posting('a', 'Designer'),
  posting('c', 'Accountant', { postedAt: '2026-11-17' })];
 expect(searchPostings(rows, { targetRoles: ['Data Engineer'] }, { employerId: 'other', offset: 0, limit: 10 }))
  .toEqual({ postings: [rows[2], rows[1], rows[0]], nextOffset: null });
});

it('covers exactly the 30 verified ATS identities with dated primary evidence and sectors', () => {
 expect(Object.keys(classifications).sort()).toEqual(verifiedEmployers.map(row => `${row.source}:${row.token}`).sort());
 for (const [key, entry] of Object.entries(classifications)) {
  expect(key).toBe(`${entry.source}:${entry.token}`);
  expect(entry.sector).toBeTruthy();
  expect(entry.evidenceUrl).toMatch(/^https:\/\//);
  expect(Number.isFinite(Date.parse(entry.verifiedAt))).toBe(true);
 }
 expect(Object.values(classifications).filter(row => row.category === 'unclassified').map(row => row.displayName)).toEqual(['InnovationTeam', 'Pronto', 'KitchenPark', 'webook.com']);
});

it('fills verified metadata by ATS identity and keeps uncertain stages unclassified', () => {
 const result = classifyEmployer({source:'workable', token:'salla', company_category:'unclassified', sector:null});
 expect(result).toMatchObject({company_category:'scaleup',sector:'E-commerce software',category_evidence:{source:'https://salla.com/en/ai-info',verifiedAt:'2026-11-17'}});
 expect(classifyEmployer({source:'workable',token:'innovationteam',company_category:'unclassified'})).toMatchObject({company_category:'unclassified',sector:'IT services and consulting',category_evidence:null});
 expect(classifyEmployer({source:'greenhouse',token:'salla',company_category:'unclassified'}).company_category).toBe('unclassified');
});

it('corrects older dated metadata but preserves newer reviews including deliberate unknowns', () => {
 expect(classifyEmployer({source:'workable',token:'lucidya',company_category:'startup',sector:'Software',classification_verified_at:'2026-11-16'}).company_category).toBe('scaleup');
 for (const category of ['enterprise', 'unclassified']) for (const verifiedAt of ['2026-11-17', '2026-11-18']) {
  const result = classifyEmployer({source:'workable',token:'salla',company_category:category,sector:null,classification_source:'https://example.test/owner-review',classification_verified_at:verifiedAt});
  expect(result).toMatchObject({company_category:category,sector:null,classification_source:'https://example.test/owner-review',classification_verified_at:verifiedAt});
 }
 expect(classifyEmployer({source:'workable',token:'salla',company_category:'enterprise',sector:'Owner sector'})).toMatchObject({company_category:'enterprise',sector:'Owner sector'});
 const mixed = classifyEmployer({source:'workable',token:'salla',company_category:'enterprise',sector:null,classification_source:'https://example.test/owner-review'});
 expect(mixed).toMatchObject({company_category:'enterprise',sector:'E-commerce software',classification_source:'https://example.test/owner-review',category_evidence:{source:'https://example.test/owner-review'},sector_evidence:{source:'https://salla.com/en/ai-info'}});
});

it.each(['elm', 'Elm', 'ceer', 'علم', 'سير', 'motors'])('finds employer vacancies for %s', query => {
 const companies = [
  { id: 'a', display_name: 'Elm', source: 'jsonld', token: 'https://career.elm.sa/search/?q=' },
  { id: 'b', display_name: 'Ceer Motors', source: 'jsonld', token: 'https://jobs.ceermotors.com/search/?q=' },
 ];
 const rows = companies.map(company => ({id: company.id, companyId: company.id, title:'Financial Analyst', location:'Riyadh', firstSeenAt:'2026-11-16', postedAt:null} as FeedPosting));
 expect(searchPostings(rows, {targetRoles:[]}, {offset:0, limit:10, query, companies}).postings.map(row => row.id))
  .toEqual([['elm', 'Elm', 'علم'].includes(query) ? 'a' : 'b']);
});
