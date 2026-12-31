import { describe, it, expect } from 'vitest';
import { selectAlertPostings, renderJobAlert, canRetryDelivery } from '../job-alerts.js';
import { createPostingFilter, dropReason, matchesTargetRole } from '../../../src/lib/jobs/filters.js';
const now = Date.parse('2026-11-14T12:00:00Z');
const posting = { id: 'p', companyId: 'c', companyName: '<Co>', title: 'AI Engineer', location: 'Riyadh', applyUrl: 'https://example.com/job', postedAt: '2026-11-14T10:00:00Z', firstSeenAt: '2026-11-14T11:00:00Z', publicationKind: 'published' as const, publicationPrecision: 'timestamp' as const };
describe('free job alerts', () => {
 it('checks roles only as needed for one posting and agrees with the prepared batch filter', () => {
  const roles = ['AI Engineer', 'محلل بيانات'];
  let reads = 0;
  const intent = { targetRoles: [...roles] };
  Object.defineProperty(intent.targetRoles, 1, { get() { reads++; return roles[1]; } });
  expect(dropReason({ ...posting, location: 'Dubai' }, intent)).toBe('location');
  expect(dropReason(posting, intent)).toBeNull();
  expect(reads).toBe(0);
  for (const targetRoles of [[], ['Senior'], roles, ['Engineer'], ['Sales Manager']]) {
   const batch = createPostingFilter({ targetRoles });
   for (const title of ['AI Engineer', 'محلل بيانات', 'Mechanical Engineer', 'Sales Consultant']) {
    const job = { ...posting, title };
    expect(batch(job)).toBe(dropReason(job, { targetRoles }));
   }
  }
  expect(matchesTargetRole('AI Engineer', ['Senior'])).toBe(false);
 });
 it('uses deterministic preferences, strict freshness and dismissals', () => {
  expect(selectAlertPostings([posting], { targetRoles: ['AI Engineer'] }, new Set(), now)).toEqual([posting]);
  expect(selectAlertPostings([posting], { targetRoles: [] }, new Set(), now)).toEqual([]);
  expect(selectAlertPostings([posting], { targetRoles: ['Accountant'] }, new Set(), now)).toEqual([]);
  expect(selectAlertPostings([posting], { targetRoles: ['AI Engineer'] }, new Set(['p']), now)).toEqual([]);
  expect(selectAlertPostings([{ ...posting, publicationKind: 'unknown' }], { targetRoles: ['AI Engineer'] }, new Set(), now)).toEqual([]);
 });
 it('keeps generic fallback local to each role and each alert batch', () => {
  const jobs = ['Tax Analyst', 'Risk Engineer', 'AI Researcher', 'Salesforce Developer'].map(
   (title, index) => ({ ...posting, title, id: String(index) }),
  );
  const intent = { targetRoles: ['AI Engineer', 'Analyst', 'Sales Representative'] };
  expect(selectAlertPostings(jobs, intent, new Set(), now)).toEqual([jobs[0], jobs[2]]);
  intent.targetRoles = ['Engineer'];
  expect(selectAlertPostings(jobs, intent, new Set(), now)).toEqual([jobs[1]]);
  expect(selectAlertPostings(jobs, { targetRoles: ['Senior'] }, new Set(), now)).toEqual(jobs);
 });
 it('isolates Arabic discipline and generic role matches between subscribers', () => {
  const jobs = [
   { ...posting, id: 'data', title: 'مهندس بيانات' },
   { ...posting, id: 'power', title: 'مهندس كهرباء' },
   { ...posting, id: 'tax', title: 'محلل ضرائب' },
  ];
  const first = { targetRoles: ['مهندس بيانات', 'محلل'] };
  const second = { targetRoles: ['مهندس كهرباء'] };
  const ids = (intent: typeof first) => selectAlertPostings(jobs, intent, new Set(), now).map(job => job.id);
  expect(ids(first)).toEqual(['data', 'tax']);
  expect(ids(second)).toEqual(['power']);
  expect(ids(first)).toEqual(['data', 'tax']);
 });
 it('escapes email content and excludes unsafe application links', () => {
  const mail = renderJobAlert([posting], 'ar', 'https://watheqai.app', 'abc');
  expect(mail.html).toContain('&lt;Co&gt;'); expect(mail.html).toContain('dir="rtl"');
  expect(mail.text).toContain('https://example.com/job');
  expect(selectAlertPostings([{ ...posting, applyUrl: 'javascript:alert(1)' }], { targetRoles: ['Engineer'] }, new Set(), now)).toEqual([]);
 });
 it('never blindly retries a delivery after the provider key expires', () => {
  expect(canRetryDelivery(new Date(now - 23 * 3600000).toISOString(), now)).toBe(true);
  expect(canRetryDelivery(new Date(now - 24 * 3600000).toISOString(), now)).toBe(false);
 });
});
