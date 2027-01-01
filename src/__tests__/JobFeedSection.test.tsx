const outcome = vi.hoisted(() => vi.fn());
vi.mock('@/lib/utils/userOutcome', () => ({ reportUserOutcome: outcome }));
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

// A fresh `t` per render, which is what react-i18next does in production when the
// i18n instance emits load events. Anything that puts `t` in an effect dependency
// list loops forever against this mock — which is exactly what shipped once.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>) =>
      typeof fallbackOrOptions === 'string' ? fallbackOrOptions : key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('../components/ui/GlassCard', () => ({
  GlassCard: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock('../components/ui/GlassButton', () => ({
  // Mirrors the real GlassButton's contract: isLoading ORs into disabled and is
  // consumed rather than spread onto the DOM node. Without this a test asserting
  // a pending button is disabled would be asserting against the mock, not the app.
  GlassButton: ({ children, isLoading, disabled, ...props }: { children: ReactNode; isLoading?: boolean; disabled?: boolean }) => (
    <button {...props} disabled={disabled || isLoading}>{children}</button>
  ),
}));

const mockSearchIntent = vi.fn();
const mockActiveResume = vi.fn();
const mockSetSearchIntent = vi.fn();

vi.mock('@/lib/stores/resumeStore', () => ({
  useSearchIntent: () => mockSearchIntent(),
  useActiveResume: () => mockActiveResume(),
  // getState() is read back after a write, so it answers from the same source the
  // hook does — an inert setter would let a test pass while the feed never moved.
  useResumeStore: {
    getState: () => ({ setSearchIntent: mockSetSearchIntent, searchIntent: mockSearchIntent() }),
  },
}));

vi.mock('@/services/pipeline', () => ({ createJobApplication: vi.fn() }));

const mockListTracked = vi.fn();
const mockListPostings = vi.fn();
const mockTrackCompany = vi.fn();
const mockUntrackCompany = vi.fn();
const mockResolveCompany = vi.fn();
const mockSaveSearchIntent = vi.fn();
const mockVerifyFeedPosting = vi.fn();
const mockRequirements = vi.fn();
const mockProfile = vi.fn();

vi.mock('@/services/jobFeed', () => ({
  loadCandidateProfile: () => mockProfile(),
  loadJobRequirements: (ids: string[]) => mockRequirements(ids),
  listTrackedCompanies: () => mockListTracked(),
  listOpenPostings: () => mockListPostings(),
  listFeedState: () => Promise.resolve(new Map()),
  readLastFeedSeenAt: () => Promise.resolve(null),
  fetchServerSearchIntent: () => Promise.resolve(null),
  touchLastFeedSeenAt: () => Promise.resolve(),
  getPostingDescription: () => Promise.resolve(''),
  resolveCompany: (query: string) => mockResolveCompany(query),
  trackCompany: (input: unknown) => mockTrackCompany(input),
  untrackCompany: (id: string) => mockUntrackCompany(id),
  recrawlTrackedCompanies: () => Promise.resolve({ data: { dispatched: 0, skipped: 0, crawlDispatched: false }, error: null }),
  saveSearchIntent: (intent: unknown) => mockSaveSearchIntent(intent),
  verifyFeedPosting: (...args: unknown[]) => mockVerifyFeedPosting(...args),
  setFeedState: vi.fn(),
}));

import { JobFeedSection } from '../components/sections/JobFeedSection';
import { useResumeLibraryStore } from '@/lib/resumeLibrary';

const SENIOR_INTENT = {
  targetRoles: ['Senior AI Engineer'],
  seniority: 'senior' as const,
  meta: { confidence: 'high' as const, completeness: 100, updatedAt: '2026-08-29T00:00:00.000Z' },
};

// Dates are relative on purpose: the feed now defaults to a seven-day window, so
// a fixture pinned to a calendar date ages out of its own test suite.
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

function posting(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    companyId: 'c1',
    companyName: 'Salla',
    title: 'Senior AI Engineer',
    location: 'Riyadh, Saudi Arabia',
    applyUrl: 'https://apply.workable.com/salla/j/ABC/',
    postedAt: daysAgo(0.1),
    publicationKind: 'published',
    publicationPrecision: 'timestamp',
    firstSeenAt: daysAgo(2),
    ...overrides,
  };
}

const company = {
  companyId: 'c1',
  displayName: 'Salla',
  source: 'workable',
  token: 'salla',
  trackedSince: daysAgo(30),
  lastFetchedAt: daysAgo(1),
  lastStatus: 'ok' as const,
  lastJobCount: 28,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockSearchIntent.mockReturnValue(SENIOR_INTENT);
  mockActiveResume.mockReturnValue(null);
  mockListTracked.mockResolvedValue({ companies: [], error: null });
  mockListPostings.mockResolvedValue({ postings: [], error: null });
  mockTrackCompany.mockResolvedValue({ data: null, error: null });
  mockResolveCompany.mockResolvedValue({ data: null, error: null });
  mockUntrackCompany.mockResolvedValue({ data: null, error: null });
  mockSaveSearchIntent.mockResolvedValue({ error: null });
  mockVerifyFeedPosting.mockResolvedValue({ results: [], failures: [], error: null });
  mockRequirements.mockResolvedValue({ data: { requirements: {} }, error: null });
  mockProfile.mockResolvedValue(null);
  useResumeLibraryStore.setState({ entries: [], activeResumeId: null, initialized: false });
});

function activateFirstResume() {
  const parsedResume = { basics: { name: 'Candidate', label: '', email: '', phone: '', summary: '', location: { city: '', countryCode: '', region: '' }, profiles: [] }, work: [], education: [], skills: [], projects: [] };
  useResumeLibraryStore.setState({ initialized: true, activeResumeId: 'cv', entries: [
    { id: 'cv', name: 'CV', parsedResume, plainText: 'Synthetic', fingerprint: 'one', createdAt: 1, updatedAt: 1 },
  ] });
}

it('browses and reloads without requirements until a resume is available', async () => {
  mockListTracked.mockResolvedValue({ companies: [company], error: null });
  mockListPostings.mockResolvedValueOnce({ postings: [posting()], error: null })
    .mockResolvedValue({ postings: [posting({ id: 'new', title: 'Senior AI Engineer II' })], error: null });
  render(<JobFeedSection />);
  await screen.findByText('Senior AI Engineer');
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  await screen.findByText('Senior AI Engineer II');
  expect(mockRequirements).not.toHaveBeenCalled();
  act(activateFirstResume);
  await waitFor(() => expect(mockRequirements.mock.calls).toEqual([[['new']]]));
  expect(mockProfile).not.toHaveBeenCalled();
  expect(mockVerifyFeedPosting).not.toHaveBeenCalled();
});

it.each(['requirements', 'profile', 'offline', 'profile error', 'no evidence', 'timeout', 'profile timeout', 'reload'])(
  'verifies one stable batch after a CV activation or feed refresh (%s)',
  async scenario => {
    const jobs = Array.from({ length: 12 }, (_, index) => posting({
      id: 'p' + index, postedAt: daysAgo((index + 1) / 24),
    }));
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: jobs, error: null });
    const profile = { capabilities: [{ skill: 'SQL', aliases: [], sourceId: 'work:0', evidence: 'Used SQL daily' }] };
    const requirements = { data: { requirements: { p11: { available: true, lines: ['SQL'] } } }, error: null };
    let finish!: () => void;
    const delayed = (value: unknown) => new Promise(resolve => { finish = () => resolve(value); });
    const slowProfile = scenario === 'profile' || scenario === 'profile timeout';
    const timeout = scenario.endsWith('timeout');
    mockProfile.mockImplementation(() => {
      if (scenario === 'profile error') return Promise.reject(new Error('Offline'));
      return slowProfile ? delayed(profile) : Promise.resolve(profile);
    });
    const reload = scenario === 'reload';
    if (reload) {
      activateFirstResume();
      mockRequirements.mockResolvedValueOnce(requirements);
    }
    mockRequirements.mockImplementation(() => {
      if (scenario === 'offline') return Promise.reject(new Error('Offline'));
      return reload || scenario === 'requirements' || scenario === 'timeout' ? delayed(requirements) : Promise.resolve(requirements);
    });
    render(<JobFeedSection />);
    await screen.findAllByText('Senior AI Engineer');
    if (scenario !== 'no evidence') mockActiveResume.mockReturnValue({ work: [{ description: 'Used SQL daily' }] });
    if (reload) await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload' })); });
    else act(activateFirstResume);
    const button = await screen.findByRole('button', { name: 'Check jobs against my CV' });
    if (timeout) vi.useFakeTimers();
    try {
      await act(async () => { fireEvent.click(button); });
      if (reload || scenario === 'requirements' || slowProfile || timeout) {
        expect(mockVerifyFeedPosting).not.toHaveBeenCalled();
        const message = screen.getByText('Preparing your job list. This may take up to 25 seconds.');
        expect(message.closest('[role="status"]')).toHaveAttribute('aria-live', 'polite');
        expect(screen.queryByText(/checked against/)).not.toBeInTheDocument();
        if (timeout) {
          await act(() => vi.advanceTimersByTimeAsync(30_000));
          expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(10);
        }
        await act(async () => finish());
      }
      const firstTen = jobs.slice(0, 10).map(row => row.id);
      const expected = reload || scenario === 'profile' || scenario === 'requirements' ? ['p11', ...firstTen.slice(0, 9)] : firstTen;
      expect(mockVerifyFeedPosting.mock.calls.map(([id]) => id)).toEqual(expected);
      expect(screen.getByText(/checked against/)).toBeInTheDocument();
      expect(screen.queryByText(/Preparing your job list/)).not.toBeInTheDocument();
      expect(mockProfile).toHaveBeenCalledTimes(scenario === 'no evidence' ? 0 : 1);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /check 10 more/i })); });
      expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(12);
      expect(new Set(mockVerifyFeedPosting.mock.calls.map(([id]) => id))).toEqual(new Set(jobs.map(job => job.id)));
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(['first CV', 'reload'])('starts a complete batch immediately without restarting on a late reorder (%s)', async scenario => {
  const jobs = [
    posting({ id: 'p2', title: 'Senior AI Engineer II', postedAt: daysAgo(0.1) }),
    posting({ id: 'p1', postedAt: daysAgo(0.2) }),
  ];
  mockListTracked.mockResolvedValue({ companies: [company], error: null });
  mockListPostings.mockResolvedValue({ postings: jobs, error: null });
  mockActiveResume.mockReturnValue({ work: [{ description: 'Used SQL daily' }] });
  let finishProfile!: () => void;
  mockProfile.mockReturnValue(new Promise(resolve => { finishProfile = () => resolve({
    capabilities: [{ skill: 'SQL', aliases: [], sourceId: 'work:0', evidence: 'Used SQL daily' }],
  }); }));
  let finishRequirements!: () => void;
  mockRequirements.mockImplementation(() => new Promise(resolve => { finishRequirements = () => resolve({
    data: { requirements: { p1: { available: true, lines: ['SQL'] } } }, error: null,
  }); }));
  const finishChecks: (() => void)[] = [];
  mockVerifyFeedPosting.mockImplementation(() => new Promise(resolve => {
    finishChecks.push(() => resolve({ results: [], failures: [], error: null }));
  }));
  if (scenario === 'reload') activateFirstResume();
  render(<JobFeedSection />);
  await screen.findByText('Senior AI Engineer II');
  if (scenario === 'reload') await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload' })); });
  else act(activateFirstResume);
  fireEvent.click(screen.getByRole('button', { name: 'Check jobs against my CV' }));
  expect(mockVerifyFeedPosting.mock.calls.map(([id]) => id)).toEqual(['p2', 'p1']);
  expect(screen.queryByText(/Preparing your job list/)).not.toBeInTheDocument();
  await act(async () => finishProfile());
  await act(async () => finishRequirements());
  expect(screen.getAllByText(/^Senior AI Engineer( II)?$/).map(node => node.textContent)).toEqual(['Senior AI Engineer', 'Senior AI Engineer II']);
  expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(2);
  expect(mockVerifyFeedPosting.mock.calls.every(([, , , signal]) => !signal.aborted)).toBe(true);
  await act(async () => finishChecks.forEach(finish => finish()));
  expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(2);
});

it.each(['pending', 'in-flight'])('discards a %s batch on CV switch and retries only on request', async phase => {
  mockListTracked.mockResolvedValue({ companies: [company], error: null });
  // A role hidden by its title could still be included by the CV evidence.
  const hidden = phase === 'pending' ? [posting({ id: 'p2', title: 'Account Executive' })] : [];
  mockListPostings.mockResolvedValue({ postings: [posting(), ...hidden], error: null });
  mockActiveResume.mockReturnValue({ work: [{ description: 'Used SQL daily' }] });
  let finish!: () => void;
  mockProfile.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(null); }));
  let finishOldCheck: (() => void) | undefined;
  if (phase === 'in-flight') mockVerifyFeedPosting.mockImplementationOnce(() => new Promise(resolve => {
    finishOldCheck = () => resolve({ results: [], failures: [], error: 'offline' });
  }));
  mockVerifyFeedPosting.mockResolvedValueOnce({ results: [], failures: [], error: 'offline' });
  render(<JobFeedSection />);
  await screen.findByText('Senior AI Engineer');
  act(activateFirstResume);
  const start = () => fireEvent.click(screen.getByRole('button', { name: 'Check jobs against my CV' }));
  start();
  const original = useResumeLibraryStore.getState().entries[0];
  act(() => useResumeLibraryStore.setState({ activeResumeId: 'other', entries: [
    original, { ...original, id: 'other', fingerprint: 'two', plainText: 'Other CV' },
  ] }));
  await act(async () => { finish(); finishOldCheck?.(); });
  if (phase === 'in-flight') {
    expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(1);
    expect(mockVerifyFeedPosting.mock.calls[0][3].aborted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Retry failed checks' })).not.toBeInTheDocument();
    mockVerifyFeedPosting.mockClear();
  } else expect(mockVerifyFeedPosting).not.toHaveBeenCalled();
  start();
  const retry = await screen.findByRole('button', { name: 'Retry failed checks' });
  expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(retry); });
  expect(mockVerifyFeedPosting.mock.calls.map(([id, resumes]) => [id, resumes[0].id]))
    .toEqual([['p1', 'other'], ['p1', 'other']]);
});

it('keeps title matching when a requirements refresh fails and an older response arrives late', async () => {
  activateFirstResume();
  mockListTracked.mockResolvedValue({ companies: [company], error: null });
  mockListPostings.mockResolvedValue({ postings: [posting()], error: null });
  mockActiveResume.mockReturnValue({ work: [{ description: 'Used SQL daily' }] });
  mockProfile.mockResolvedValue({ capabilities: [{ skill: 'SQL', aliases: [], sourceId: 'work:0', evidence: 'Used SQL daily' }] });
  let finishOld!: (value: unknown) => void;
  mockRequirements.mockReturnValueOnce(new Promise(resolve => { finishOld = resolve; }))
    .mockResolvedValueOnce({ data: null, error: 'Offline' });
  render(<JobFeedSection />);
  await screen.findByText('Senior AI Engineer');
  expect(mockRequirements).toHaveBeenCalledWith(['p1']);
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  await waitFor(() => expect(mockRequirements).toHaveBeenCalledTimes(2));
  await act(async () => finishOld({ data: { requirements: { p1: { available: true, lines: ['SQL'] } } }, error: null }));
  expect(mockVerifyFeedPosting).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Check jobs against my CV' }));
  expect(await screen.findByText('jobFeed.recommendation.unknown')).toBeInTheDocument();
  expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(1);
});

it('verifies only the active resume and hides other resumes matches', async () => {
  mockListTracked.mockResolvedValue({ companies: [company], error: null });
  mockListPostings.mockResolvedValue({ postings: [posting()], error: null });
  const parsedResume = { basics: { name: 'Candidate', label: '', email: '', phone: '', summary: '', location: { city: '', countryCode: '', region: '' }, profiles: [] }, work: [], education: [], skills: [], projects: [] };
  useResumeLibraryStore.setState({
    initialized: true,
    activeResumeId: 'universal',
    entries: [
      { id: 'universal', name: 'Universal', sourceFileName: 'universal.pdf', parsedResume, plainText: 'software', fingerprint: 'u1', createdAt: 1, updatedAt: 1 },
      { id: 'service', name: 'Customer Service', sourceFileName: 'service.pdf', parsedResume, plainText: 'customer service', fingerprint: 's1', createdAt: 2, updatedAt: 2 },
    ],
  });
  mockVerifyFeedPosting.mockResolvedValue({
    error: null,
    failures: [],
    results: [
      { resumeId: 'universal', resumeFingerprint: 'u1', cached: false, match: { score: 42, strategicRealityCheck: null } },
      { resumeId: 'service', resumeFingerprint: 's1', cached: false, match: { score: 84, strategicRealityCheck: null } },
    ],
  });

  render(<JobFeedSection />);
  const verify = await screen.findByRole('button', { name: 'Check jobs against my CV' });
  expect(mockVerifyFeedPosting).not.toHaveBeenCalled();
  fireEvent.click(verify);

  await waitFor(() => expect(mockVerifyFeedPosting).toHaveBeenCalled());
  expect(mockVerifyFeedPosting.mock.calls[0][1]).toEqual([{ id: 'universal', fingerprint: 'u1', text: 'software' }]);
  expect(screen.queryByText(/84%/)).not.toBeInTheDocument();
});

it('checks the first ten deterministic candidates and waits for an explicit request to check more', async () => {
  mockListTracked.mockResolvedValue({ companies: [company], error: null });
  mockListPostings.mockResolvedValue({
    postings: Array.from({ length: 11 }, (_, index) => posting({
      id: `posting-${index}`,
      title: `Senior AI Engineer ${index}`,
    })),
    error: null,
  });
  const parsedResume = { basics: { name: 'Candidate', label: '', email: '', phone: '', summary: '', location: { city: '', countryCode: '', region: '' }, profiles: [] }, work: [], education: [], skills: [], projects: [] };
  useResumeLibraryStore.setState({
    initialized: true,
    activeResumeId: 'resume-0',
    entries: Array.from({ length: 5 }, (_, index) => ({
      id: `resume-${index}`,
      name: `Resume ${index}`,
      sourceFileName: `resume-${index}.pdf`,
      parsedResume,
      plainText: `Resume ${index}`,
      fingerprint: `fingerprint-${index}`,
      createdAt: index,
      updatedAt: index,
    })),
  });

  render(<JobFeedSection />);
  const verify = await screen.findByRole('button', { name: 'Check jobs against my CV' });
  expect(mockVerifyFeedPosting).not.toHaveBeenCalled();
  fireEvent.click(verify);

  await waitFor(() => expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(10));
  expect(screen.getByRole('button', { name: /check 10 more/i })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /check 10 more/i }));
  await waitFor(() => expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(11));
});

it('ignores a late result from the previously selected resume', async () => {
  mockListTracked.mockResolvedValue({ companies: [company], error: null });
  mockListPostings.mockResolvedValue({ postings: [posting()], error: null });
  const parsedResume = { basics: { name: 'Candidate', label: '', email: '', phone: '', summary: '', location: { city: '', countryCode: '', region: '' }, profiles: [] }, work: [], education: [], skills: [], projects: [] };
  useResumeLibraryStore.setState({ initialized: true, activeResumeId: 'a', entries: [
    { id: 'a', name: 'A.pdf', parsedResume, plainText: 'a', fingerprint: 'a1', createdAt: 1, updatedAt: 1 },
    { id: 'b', name: 'B.pdf', parsedResume, plainText: 'b', fingerprint: 'b1', createdAt: 2, updatedAt: 2 },
  ] });
  let resolveA: (value: unknown) => void = () => {};
  mockVerifyFeedPosting.mockImplementation((_postingId, resumes) => resumes[0].id === 'a'
    ? new Promise(resolve => { resolveA = resolve; })
    : Promise.resolve({ results: [{ resumeId: 'b', resumeFingerprint: 'b1', cached: false, match: { score: 82, strategicRealityCheck: null } }], failures: [], error: null }));

  render(<JobFeedSection />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check jobs against my CV' }));
  await waitFor(() => expect(mockVerifyFeedPosting).toHaveBeenCalled());
  act(() => useResumeLibraryStore.setState({ activeResumeId: 'b' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check jobs against my CV' }));
  expect(await screen.findByText(/82%/)).toBeInTheDocument();
  await act(async () => resolveA({ results: [{ resumeId: 'a', resumeFingerprint: 'a1', cached: false, match: { score: 96, strategicRealityCheck: null } }], failures: [], error: null }));
  expect(screen.queryByText(/96%/)).not.toBeInTheDocument();
});

it('keeps the same two checks in flight when the display clock advances', async () => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting({ id: 'first', postedAt: daysAgo(0), firstSeenAt: daysAgo(0) }), posting({ id: 'second', postedAt: daysAgo(0), firstSeenAt: daysAgo(0) })], error: null });
    const parsedResume = { basics: { name: 'Candidate', label: '', email: '', phone: '', summary: '', location: { city: '', countryCode: '', region: '' }, profiles: [] }, work: [], education: [], skills: [], projects: [] };
    useResumeLibraryStore.setState({ initialized: true, activeResumeId: 'a', entries: [
      { id: 'a', name: 'A.pdf', parsedResume, plainText: 'resume text', fingerprint: 'a1', createdAt: 1, updatedAt: 1 },
    ] });
    mockVerifyFeedPosting.mockImplementation(() => new Promise(() => {}));
    // Flush the resolved load promises and verification effect before ticking time.
    // waitFor polling also uses setInterval, which this test deliberately freezes.
    await act(async () => { render(<JobFeedSection />); });
    expect(mockVerifyFeedPosting).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check jobs against my CV' })));
    expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(2);
    const initialSignals = mockVerifyFeedPosting.mock.calls.map(call => call[3] as AbortSignal);
    act(() => vi.advanceTimersByTime(60_000));
    expect(mockVerifyFeedPosting).toHaveBeenCalledTimes(2);
    expect(initialSignals.every(signal => !signal.aborted)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

describe('Saudi starter companies', () => {
  it('offers verified Saudi employers before the user has followed anything', async () => {
    render(<JobFeedSection />);

    expect(await screen.findByRole('button', { name: 'Salla' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tabby' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lean Technologies' })).toBeInTheDocument();
  });

  it('tracks a starter directly instead of probing every provider for its name', async () => {
    render(<JobFeedSection />);

    const salla = await screen.findByRole('button', { name: 'Salla' });
    fireEvent.click(salla);

    await waitFor(() =>
      expect(mockTrackCompany).toHaveBeenCalledWith({
        source: 'workable',
        token: 'salla',
        displayName: 'Salla',
      }),
    );
    // The handle is already known, so nothing should fan out across the boards.
    expect(mockResolveCompany).not.toHaveBeenCalled();
  });

  it('stops offering a company once it is followed, and keeps offering the rest', async () => {
    // Discovery must survive the first follow — the chips live in the add-company
    // card, not the empty state, so they do not vanish the moment a user starts.
    mockListTracked.mockResolvedValue({
      companies: [{ ...company, token: 'salla' }],
      error: null,
    });

    render(<JobFeedSection />);

    expect(await screen.findByRole('button', { name: 'Tabby' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Salla' })).not.toBeInTheDocument();
  });
});

describe('starter chips that lead nowhere today', () => {
  it('does not offer an empty board under the same promise as a hiring one', async () => {
    // Seven of the thirteen starters are readable accounts with nothing posted.
    // Offered identically, tapping one means a wait and then an empty feed, which
    // a user cannot tell apart from a broken feature.
    render(<JobFeedSection />);

    expect(await screen.findByText('Saudi employers we can read')).toBeInTheDocument();
    expect(screen.getByText('Readable boards with nothing posted')).toBeInTheDocument();
  });

  it('still lets an empty board be followed, so its first role arrives', async () => {
    render(<JobFeedSection />);

    const jahez = await screen.findByRole('button', { name: 'Jahez' });
    fireEvent.click(jahez);

    await waitFor(() =>
      expect(mockTrackCompany).toHaveBeenCalledWith({
        source: 'workable',
        token: 'jahez',
        displayName: 'Jahez',
      }),
    );
  });
});

describe('JobFeedSection empty states', () => {
  it('asks for a company when none are followed', async () => {
    render(<JobFeedSection />);
    expect(await screen.findByText('Follow a company to start seeing roles.')).toBeInTheDocument();
  });

  it('offers past employers from the CV as one-tap starting points', async () => {
    mockActiveResume.mockReturnValue({
      work: [{ name: 'Salla' }, { name: 'Tabby' }, { name: 'Salla' }],
    });

    render(<JobFeedSection />);

    expect(await screen.findByRole('button', { name: 'Salla' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tabby' })).toBeInTheDocument();
    // Deduplicated, so the repeated employer is offered once.
    expect(screen.getAllByRole('button', { name: 'Salla' })).toHaveLength(1);
  });

  it('routes to setting a target role rather than showing a blank list', async () => {
    mockSearchIntent.mockReturnValue(null);
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);

    expect(await screen.findByText('Set your target role first.')).toBeInTheDocument();
  });

  it('says which rule emptied the feed when everything is filtered out', async () => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({
      postings: [posting({ id: 'dubai', location: 'Dubai, UAE' })],
      error: null,
    });

    render(<JobFeedSection />);

    expect(await screen.findByText('Nothing matched today.')).toBeInTheDocument();
  });
});

describe('JobFeedSection feed rows', () => {
  beforeEach(() => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
  });

  it('shows the company and a deterministic reason', async () => {
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);

    expect(await screen.findByText('Senior AI Engineer')).toBeInTheDocument();
    // Salla appears both on its filter chip and on the posting row.
    expect(screen.getAllByText(/Salla/).length).toBeGreaterThan(0);
    // One sentence that names what it counted, in place of the old bare "2/2"
    // circle plus a second overlapping line. The wording itself is asserted in
    // JobFeedSection.savedRow.test.tsx, which interpolates.
    expect(screen.getByText('jobFeed.why.titleMatch')).toBeInTheDocument();
  });

  it('links straight to the employer posting', async () => {
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);

    const link = await screen.findByRole('link', { name: /View posting/ });
    expect(link).toHaveAttribute('href', 'https://apply.workable.com/salla/j/ABC/');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('offers no action that rewrites the CV on its own', async () => {
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    const labels = screen.getAllByRole('button').map((button) => button.textContent ?? '');
    expect(labels.some((label) => /tailor/i.test(label))).toBe(false);
    expect(screen.getByRole('button', { name: 'Save to pipeline' })).toBeInTheDocument();
  });

  it('drops a role whose title says it is elsewhere', async () => {
    mockListPostings.mockResolvedValue({
      postings: [
        posting(),
        posting({
          id: 'agoda',
          title: 'Senior AI Engineer (Bangkok based, relocation provided)',
          location: 'Riyadh',
        }),
      ],
      error: null,
    });

    render(<JobFeedSection />);

    await waitFor(() => expect(screen.getAllByText(/Senior AI Engineer/)).toHaveLength(1));
    expect(screen.queryByText(/Bangkok/)).not.toBeInTheDocument();
  });
});

describe('render stability', () => {
  /**
   * React error #185 in production: `load` closed over `t`, so it sat in the load
   * effect's dependency list. Each load fired six setState calls, the re-render
   * produced a new `t`, and the effect ran again — forever. Dev never showed it
   * because `t` happened to stay stable there.
   */
  it('loads once even though every render produces a new t', async () => {
    render(<JobFeedSection />);

    await screen.findByText('Follow a company to start seeing roles.');
    // Give any runaway effect several frames to prove itself.
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(mockListTracked).toHaveBeenCalledTimes(1);
    expect(mockListPostings).toHaveBeenCalledTimes(1);
  });

  it('still reports a failed load to the user', async () => {
    mockListTracked.mockResolvedValue({ companies: [], error: 'boom' });

    render(<JobFeedSection />);

    expect(await screen.findByText('Could not load your feed. Try again.')).toBeInTheDocument();
    expect(outcome).toHaveBeenCalledWith('feed_load_failed');
    expect(mockListTracked).toHaveBeenCalledTimes(1);
  });
});

describe('searching by company name', () => {
  it('finds a known company typed in Arabic', async () => {
    /*
     * toHandle strips everything outside [a-z0-9-], so an Arabic name collapsed to
     * an empty string and no board was ever probed: "تامارا" could not resolve
     * while "Tamara" could. Known companies match on either name, before any
     * network call.
     */
    render(<JobFeedSection />);
    await screen.findByRole('button', { name: 'Tabby' });

    fireEvent.change(screen.getByLabelText('Add a company'), { target: { value: 'تامارا' } });
    fireEvent.click(screen.getByRole('button', { name: /Add company/ }));

    expect(await screen.findByRole('button', { name: /Follow this board/ })).toBeInTheDocument();
    // Matched locally, so nothing fanned out across the providers.
    expect(mockResolveCompany).not.toHaveBeenCalled();
  });

  it('follows the company that Arabic search matched', async () => {
    render(<JobFeedSection />);
    await screen.findByRole('button', { name: 'Tabby' });

    fireEvent.change(screen.getByLabelText('Add a company'), { target: { value: 'تامارا' } });
    fireEvent.click(screen.getByRole('button', { name: /Add company/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Follow this board/ }));

    await waitFor(() =>
      expect(mockTrackCompany).toHaveBeenCalledWith({
        source: 'greenhouse',
        token: 'tamara',
        displayName: 'Tamara',
      }),
    );
  });

  it('clears the search once the company is followed', async () => {
    // The follow succeeded but the panel stayed put, so the click read as a
    // no-op even though the company had been tracked.
    render(<JobFeedSection />);
    await screen.findByRole('button', { name: 'Tabby' });

    fireEvent.change(screen.getByLabelText('Add a company'), { target: { value: 'تامارا' } });
    fireEvent.click(screen.getByRole('button', { name: /Add company/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Follow this board/ }));

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Follow this board/ })).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText('Add a company')).toHaveValue('');
  });

  it('hides the starter chips while a result is on screen', async () => {
    render(<JobFeedSection />);
    await screen.findByRole('button', { name: 'Tabby' });

    fireEvent.change(screen.getByLabelText('Add a company'), { target: { value: 'تامارا' } });
    fireEvent.click(screen.getByRole('button', { name: /Add company/ }));

    await screen.findByRole('button', { name: /Follow this board/ });
    // A followable row of chips under a search result read as a contradiction.
    expect(screen.queryByRole('button', { name: 'Tabby' })).not.toBeInTheDocument();
  });
});

describe('removing a company', () => {
  it('drops the row immediately rather than waiting on the network', async () => {
    let resolveUntrack: (value: { data: null; error: null }) => void = () => {};
    mockUntrackCompany.mockReturnValue(new Promise((resolve) => { resolveUntrack = resolve; }));
    mockListTracked.mockResolvedValue({ companies: [company], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Salla');
    fireEvent.click(screen.getByRole('button', { name: 'Manage companies' }));

    fireEvent.click(screen.getByRole('button', { name: 'Stop following' }));

    // Gone before the request settles. Asserted on the row's own control, because
    // the name reappears as a starter chip the moment it stops being followed.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Stop following' })).not.toBeInTheDocument(),
    );
    resolveUntrack({ data: null, error: null });
    // And no full refetch to remove one row.
    expect(mockListTracked).toHaveBeenCalledTimes(1);
  });

  it('puts the row back when the server refuses', async () => {
    mockUntrackCompany.mockResolvedValue({ data: null, error: 'nope' });
    mockListTracked.mockResolvedValue({ companies: [company], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Salla');
    fireEvent.click(screen.getByRole('button', { name: 'Manage companies' }));

    fireEvent.click(screen.getByRole('button', { name: 'Stop following' }));

    expect(await screen.findByText('nope')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop following' })).toBeInTheDocument();
  });
});

describe('company filter chips', () => {
  const tabby = {
    ...company,
    companyId: 'c2',
    displayName: 'Tabby',
    token: 'tabby',
    source: 'pinpoint',
  };

  it('offers no filter until there is more than one company to filter by', async () => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    // A control with a single option is decoration, not a filter.
    expect(screen.queryByLabelText('jobFeed.filters.companyAllLabel')).not.toBeInTheDocument();
  });

  it('narrows the feed to the company whose chip is pressed', async () => {
    mockListTracked.mockResolvedValue({ companies: [company, tabby], error: null });
    mockListPostings.mockResolvedValue({
      postings: [
        posting({ id: 'salla-role', title: 'Senior AI Engineer' }),
        posting({ id: 'tabby-role', companyId: 'c2', companyName: 'Tabby', title: 'Senior AI Scientist' }),
      ],
      error: null,
    });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    const chip = screen
      .getAllByRole('button')
      .find((button) => button.getAttribute('aria-label') === 'jobFeed.filters.companySelect'
        && (button.textContent ?? '').includes('Tabby'));
    fireEvent.click(chip as HTMLElement);

    await waitFor(() => expect(screen.queryByText('Senior AI Engineer')).not.toBeInTheDocument());
    expect(screen.getByText('Senior AI Scientist')).toBeInTheDocument();
  });

  it('says the filter emptied the feed rather than claiming nothing was checked', async () => {
    // Nothing was rejected here — the user narrowed the question. "0 roles were
    // checked and none cleared your filters" would be false on both counts.
    mockListTracked.mockResolvedValue({ companies: [company, tabby], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting({ id: 'salla-role' })], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    const chip = screen
      .getAllByRole('button')
      .find((button) => button.getAttribute('aria-label') === 'jobFeed.filters.companySelect'
        && (button.textContent ?? '').includes('Tabby'));
    fireEvent.click(chip as HTMLElement);

    expect(await screen.findByText('No open roles from the companies you picked.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show all companies' }));
    expect(await screen.findByText('Senior AI Engineer')).toBeInTheDocument();
  });
});

describe('recency', () => {
  beforeEach(() => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
  });

  it('keeps the strict default empty until the user explicitly widens it', async () => {
    mockListPostings.mockResolvedValue({ postings: [posting({ postedAt: daysAgo(20) })], error: null });
    render(<JobFeedSection />);
    expect(await screen.findByText('Nothing posted in that window.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Senior AI Engineer' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Past 24 hours' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '30 days' }));
    expect(await screen.findByRole('heading', { name: 'Senior AI Engineer' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Past 24 hours' }));
    expect(await screen.findByText('Nothing posted in that window.')).toBeInTheDocument();
  });

  it('names the window as the rule when even the widened one is empty, and offers a way past it', async () => {
    mockListPostings.mockResolvedValue({
      postings: [posting({ postedAt: daysAgo(200), firstSeenAt: daysAgo(200) })],
      error: null,
    });

    render(<JobFeedSection />);

    // The rule that emptied the feed is named, never a blank screen.
    expect(await screen.findByText('Nothing posted in that window.')).toBeInTheDocument();
    expect(screen.queryByText('Senior AI Engineer')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show older roles' }));

    expect(await screen.findByText('Senior AI Engineer')).toBeInTheDocument();
  });

  it('keeps a role from a board that publishes no posting date, and says which date it is showing', async () => {
    // Pinpoint and Workday emit no date. Filtering them on first-seen would delete
    // Tabby — the largest verified board — from the feed entirely.
    mockListPostings.mockResolvedValue({
      postings: [posting({ postedAt: null, firstSeenAt: daysAgo(90) })],
      error: null,
    });

    render(<JobFeedSection />);
    await screen.findByText('Nothing posted in that window.');
    fireEvent.click(screen.getByRole('button', { name: 'Any time' }));

    expect(await screen.findByText('Senior AI Engineer')).toBeInTheDocument();
    expect(screen.getByText('jobFeed.date.seen')).toBeInTheDocument();
    expect(screen.queryByText('jobFeed.date.posted')).not.toBeInTheDocument();
  });

  it('shows no date at all when neither timestamp can be read', async () => {
    // "First seen today" derived from a value we just failed to parse is the same
    // class of invention the two-word labelling exists to prevent.
    mockListPostings.mockResolvedValue({
      postings: [posting({ postedAt: null, firstSeenAt: 'not-a-date' })],
      error: null,
    });

    render(<JobFeedSection />);
    await screen.findByText('Nothing posted in that window.');
    fireEvent.click(screen.getByRole('button', { name: 'Any time' }));

    expect(await screen.findByText('Senior AI Engineer')).toBeInTheDocument();
    expect(screen.queryByText('jobFeed.date.seen')).not.toBeInTheDocument();
    expect(screen.queryByText('jobFeed.date.posted')).not.toBeInTheDocument();
  });

  it('labels a dated posting as posted', async () => {
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);

    expect(await screen.findByText('Senior AI Engineer')).toBeInTheDocument();
    expect(screen.getByText('jobFeed.date.posted')).toBeInTheDocument();
  });
});

describe('refreshing', () => {
  it('re-reads the feed without blanking it', async () => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));

    // The row survives the reload. Reusing `loading` here swapped the whole
    // section for a spinner, so pressing Refresh made the feed vanish and return.
    expect(screen.getByText('Senior AI Engineer')).toBeInTheDocument();
    await waitFor(() => expect(mockListTracked).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Senior AI Engineer')).toBeInTheDocument();
  });
});

describe('every kept row explains why it is there', () => {
  // This file's `t` mock returns the key, so it can only prove WHICH branch rendered.
  // The full/partial distinction is asserted with real numbers in
  // JobFeedSection.savedRow.test.tsx, whose mock interpolates.
  it('renders the title-match sentence rather than a bare fraction', async () => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting({ title: 'Senior AI Researcher' })], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Researcher');

    expect(screen.getByText('jobFeed.why.titleMatch')).toBeInTheDocument();
    expect(screen.queryByText('1/2')).not.toBeInTheDocument();
  });

  it('grades coverage without the red-amber-green a hiring verdict would use', async () => {
    // Those bands belong to the Match tab, which reads the JD and the CV. Wearing
    // them here made a count of title keywords look like the same judgement.
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting({ title: 'Senior AI Researcher' })], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Researcher');

    expect(screen.getByText('jobFeed.why.titleMatch').outerHTML).not.toMatch(/emerald|amber|rose/);
  });
});

describe('the company chip carries the count, the status and the unfollow', () => {
  const tabby = {
    ...company,
    companyId: 'c2',
    displayName: 'Tabby',
    token: 'tabby',
    source: 'pinpoint',
  };

  const chipFor = (name: string) =>
    screen
      .getAllByRole('button')
      .find(
        (button) =>
          button.getAttribute('aria-label') === 'jobFeed.filters.companySelect' &&
          (button.textContent ?? '').includes(name),
      ) as HTMLElement;

  /** The count beside a chip's filter button — exact, not a substring of the name. */
  const countFor = (name: string) =>
    within(screen.getByRole('group', { name })).getByLabelText('jobFeed.companies.matchingOf');

  it('counts the roles the feed is showing, not the whole board', async () => {
    // Salla's board had 28 roles on the last crawl and two of them clear the
    // user's filters. A chip reading 28 above a list of two is the feed telling
    // the user it is hiding something.
    mockListTracked.mockResolvedValue({ companies: [company, tabby], error: null });
    mockListPostings.mockResolvedValue({
      postings: [
        posting({ id: 's1' }),
        posting({ id: 's2', title: 'Senior AI Platform Engineer' }),
        posting({ id: 's3', location: 'Dubai, UAE' }),
        posting({ id: 't1', companyId: 'c2', companyName: 'Tabby' }),
      ],
      error: null,
    });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Platform Engineer');

    expect(countFor('Salla')).toHaveTextContent(/^2$/);
    expect(screen.queryByText('28')).not.toBeInTheDocument();
  });

  it('keeps counting the whole feed when one company is selected', async () => {
    // Selecting Salla must not tell the user Tabby has nothing — it hides Tabby's
    // rows, it does not re-answer the question the other chips are asking.
    mockListTracked.mockResolvedValue({ companies: [company, tabby], error: null });
    mockListPostings.mockResolvedValue({
      postings: [
        posting({ id: 's1' }),
        posting({ id: 't1', companyId: 'c2', companyName: 'Tabby', title: 'Senior AI Scientist' }),
      ],
      error: null,
    });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Scientist');

    fireEvent.click(chipFor('Salla'));

    await waitFor(() => expect(screen.queryByText('Senior AI Scientist')).not.toBeInTheDocument());
    expect(countFor('Tabby')).toHaveTextContent(/^1$/);
  });

  it('shows the company even when it is the only one followed', async () => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(chipFor('Salla')).toBeInTheDocument();
  });

  it('no longer states a board total the feed is not showing', async () => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(screen.queryByText('jobFeed.companies.openRoles')).not.toBeInTheDocument();
  });

  it('keeps unfollow out of the way until the user asks to manage', async () => {
    // Unfollowing costs a re-crawl to undo, so it does not sit one mis-tap away
    // from the filter it shares a chip with.
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(screen.queryByRole('button', { name: 'Stop following' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Manage companies' }));

    expect(screen.getByRole('button', { name: 'Stop following' })).toBeInTheDocument();
  });

  it('never nests the unfollow control inside the filter control', async () => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');
    fireEvent.click(screen.getByRole('button', { name: 'Manage companies' }));

    const unfollow = screen.getByRole('button', { name: 'Stop following' });
    expect(chipFor('Salla').contains(unfollow)).toBe(false);
  });
});

describe('the row does not pose as a match score', () => {
  beforeEach(() => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
  });

  it('says the number came from the TITLE, and shows no percentage', async () => {
    // A bare number beside a job is read as the match score, and it is not one: this
    // is title keyword overlap, computed without ever reading the JD or the CV. The
    // old "2/2" circle said none of that, which is why it became a sentence.
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(screen.getByText('jobFeed.why.titleMatch')).toBeInTheDocument();
    expect(screen.queryByText('2/2')).not.toBeInTheDocument();
    expect(screen.queryByText('100')).not.toBeInTheDocument();
  });

  it('measures the best target role rather than the union of them all', async () => {
    mockSearchIntent.mockReturnValue({ ...SENIOR_INTENT, targetRoles: ['AI Engineer', 'Data Scientist'] });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(screen.getByText('jobFeed.why.titleMatch')).toBeInTheDocument();
    expect(screen.queryByText('2/2')).not.toBeInTheDocument();
    expect(screen.queryByText('70')).not.toBeInTheDocument();
  });
});

describe('refresh says what it refreshed', () => {
  it('does not call a database re-read a board check', async () => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    // The button re-reads what the last crawl stored. It does not go to the
    // boards, and cannot: the crawl is a secret-gated background function.
    expect(screen.getByRole('button', { name: /Reload/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
  });

  it('says when the boards were last checked, not only when the page re-read them', async () => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(screen.getByText('jobFeed.lastUpdated.boards')).toBeInTheDocument();
  });
});

describe('an empty feed names the rule for the companies the user is looking at', () => {
  const tabby = {
    ...company,
    companyId: 'c2',
    displayName: 'Tabby',
    token: 'tabby',
    source: 'pinpoint',
  };

  it('does not blame the age window for a company whose roles were never the right ones', async () => {
    // Salla's matching role is six weeks old; Tabby's only role is a different job
    // entirely. Filtered to Tabby, "nothing posted in that window" would be
    // pointing at Salla's backlog to explain a feed the user narrowed themselves.
    mockListTracked.mockResolvedValue({ companies: [company, tabby], error: null });
    mockListPostings.mockResolvedValue({
      postings: [
        posting({ id: 's1', postedAt: daysAgo(60), firstSeenAt: daysAgo(60) }),
        posting({ id: 't1', companyId: 'c2', companyName: 'Tabby', title: 'Warehouse Supervisor' }),
      ],
      error: null,
    });

    render(<JobFeedSection />);
    await screen.findByText('Nothing posted in that window.');

    const chip = screen
      .getAllByRole('button')
      .find(
        (button) =>
          button.getAttribute('aria-label') === 'jobFeed.filters.companySelect' &&
          (button.textContent ?? '').includes('Tabby'),
      ) as HTMLElement;
    fireEvent.click(chip);

    expect(await screen.findByText('Nothing matched today.')).toBeInTheDocument();
  });
});

describe('the chip says its state out loud, not only in a tooltip', () => {
  it('names the count and the board status for a screen reader', async () => {
    // `title` on a span reaches neither a touch user nor reliably a screen reader,
    // and these two states used to be rendered as visible text in the list.
    mockListTracked.mockResolvedValue({
      companies: [company, { ...company, companyId: 'c2', displayName: 'Nana', token: 'nana', lastFetchedAt: null }],
      error: null,
    });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(screen.getByLabelText('jobFeed.companies.matchingOf')).toBeInTheDocument();
    expect(screen.getByLabelText('Not checked yet')).toBeInTheDocument();
  });
});

describe('the freshness line counts boards that were actually read', () => {
  it('does not treat a failed crawl as a board check', async () => {
    // crawl-jobs-background stamps last_fetched_at alongside last_status:'failed'
    // on purpose, so a broken token is not retried every run. Reading that stamp
    // as freshness says "boards last checked an hour ago" over a feed built
    // entirely from yesterday — the exact overstatement this line exists to end.
    mockListTracked.mockResolvedValue({
      companies: [{ ...company, lastStatus: 'failed' as const, lastFetchedAt: new Date().toISOString() }],
      error: null,
    });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(screen.queryByText('jobFeed.lastUpdated.boards')).not.toBeInTheDocument();
  });

  it('reports the boards that were read when only some of them failed', async () => {
    mockListTracked.mockResolvedValue({
      companies: [
        { ...company, lastStatus: 'failed' as const, lastFetchedAt: new Date().toISOString() },
        { ...company, companyId: 'c2', displayName: 'Tabby', token: 'tabby' },
      ],
      error: null,
    });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(screen.getByText('jobFeed.lastUpdated.boards')).toBeInTheDocument();
  });
});

describe('the chip status is announced, not just drawn', () => {
  it('keeps the count and the board status out of the filter button', async () => {
    // An element's accessible name computation stops at aria-label and never
    // reaches its descendants, so anything inside the labelled filter button is
    // silent. The status is not interactive — it belongs beside the button, in
    // the group, where its own name is read.
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    const filter = screen
      .getAllByRole('button')
      .find((button) => button.getAttribute('aria-label') === 'jobFeed.filters.companySelect') as HTMLElement;
    const status = screen.getByLabelText('jobFeed.companies.matchingOf');

    expect(status).toHaveTextContent('1');
    expect(filter.contains(status)).toBe(false);
  });
});

describe('unfollowing does not strand the keyboard', () => {
  it('moves focus to the manage control when the focused chip is removed', async () => {
    // The chip row is the only place a company can be unfollowed, so the button
    // that vanishes under the user is the one they were standing on. Focus falls
    // to <body> and the tab order restarts at the top of the page.
    mockListTracked.mockResolvedValue({
      companies: [company, { ...company, companyId: 'c2', displayName: 'Tabby', token: 'tabby' }],
      error: null,
    });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');
    fireEvent.click(screen.getByRole('button', { name: 'Manage companies' }));

    fireEvent.click(within(screen.getByRole('group', { name: 'Tabby' })).getByRole('button', { name: 'Stop following' }));

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Done' })),
    );
  });
});

describe('the age window is not widened by a filter the user applied', () => {
  it('leaves the window alone when it is a company filter that emptied the view', async () => {
    // Salla's only matching role is two months old; Tabby posted this week. Under
    // the seven-day default the feed is not empty — it is showing Tabby. Narrowing
    // to Salla must not widen the window for every company and announce "nothing
    // was posted in the last week", which is false of the feed the user just left.
    mockListTracked.mockResolvedValue({
      companies: [company, { ...company, companyId: 'c2', displayName: 'Tabby', token: 'tabby' }],
      error: null,
    });
    mockListPostings.mockResolvedValue({
      postings: [
        posting({ id: 's1', postedAt: daysAgo(60), firstSeenAt: daysAgo(60) }),
        posting({
          id: 't1',
          companyId: 'c2',
          companyName: 'Tabby',
          title: 'Senior AI Scientist',
          postedAt: daysAgo(0.1),
    publicationKind: 'published',
    publicationPrecision: 'timestamp',
          firstSeenAt: daysAgo(2),
        }),
      ],
      error: null,
    });

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Scientist');

    const chip = screen
      .getAllByRole('button')
      .find(
        (button) =>
          button.getAttribute('aria-label') === 'jobFeed.filters.companySelect' &&
          (button.textContent ?? '').includes('Salla'),
      ) as HTMLElement;
    fireEvent.click(chip);

    expect(await screen.findByText('Nothing posted in that window.')).toBeInTheDocument();
    expect(
      screen.queryByText('Nothing was posted in the last week, so this is the last 30 days.'),
    ).not.toBeInTheDocument();
    // And the window the user is on is still the one they were given.
    expect(screen.getByRole('button', { name: 'Past 24 hours' })).toHaveAttribute('aria-pressed', 'true');
  });
});


const CV = {
  basics: { name: 'Abdullah', label: 'Senior AI Engineer' },
  work: [{ name: 'Salla', position: 'Data Analyst' }],
};

describe('target roles the CV already implies', () => {
  beforeEach(() => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });
    mockActiveResume.mockReturnValue(CV);

    // A stateful stand-in for the store: a write is visible to the next read, and
    // the store stamps meta on the way in, exactly as the real one does.
    let current: unknown = null;
    mockSearchIntent.mockImplementation(() => current);
    mockSetSearchIntent.mockImplementation((next: { meta?: Record<string, unknown> }) => {
      current = { ...next, meta: { ...next.meta, completeness: 75, updatedAt: 'stamped' } };
    });
  });

  it('shows the feed as soon as a role is picked', async () => {
    render(<JobFeedSection />);
    await screen.findByText('Set your target role first.');

    fireEvent.click(screen.getByRole('button', { name: 'Senior AI Engineer' }));

    // The row, not the chip: the chip is gone once the role is being filtered on.
    expect(await screen.findByRole('heading', { name: 'Senior AI Engineer' })).toBeInTheDocument();
    expect(screen.queryByText('Set your target role first.')).not.toBeInTheDocument();
  });

  it('sends the server what the store stamped, not the draft it was handed', async () => {
    // completeness and updatedAt are computed inside the store. Posting the draft
    // would put a placeholder on the profile row that outlives this session.
    render(<JobFeedSection />);
    await screen.findByText('Set your target role first.');

    fireEvent.click(screen.getByRole('button', { name: 'Data Analyst' }));

    await waitFor(() =>
      expect(mockSaveSearchIntent).toHaveBeenCalledWith(
        expect.objectContaining({ meta: expect.objectContaining({ completeness: 75 }) }),
      ),
    );
  });

  it('offers the roles from the CV instead of a dead end', async () => {
    // "Set your target role first" with no way to set one is a wall. The CV
    // already says what this person does, in their own words.
    mockSearchIntent.mockReturnValue(null);

    render(<JobFeedSection />);
    await screen.findByText('Set your target role first.');

    expect(screen.getByRole('button', { name: 'Senior AI Engineer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Data Analyst' })).toBeInTheDocument();
  });

  it('starts the feed on the role the user picked', async () => {
    mockSearchIntent.mockReturnValue(null);

    render(<JobFeedSection />);
    await screen.findByText('Set your target role first.');

    fireEvent.click(screen.getByRole('button', { name: 'Senior AI Engineer' }));

    expect(mockSetSearchIntent).toHaveBeenCalledWith(
      expect.objectContaining({ targetRoles: ['Senior AI Engineer'] }),
    );
  });

  it('remembers the pick for the next device, not just this browser', async () => {
    mockSearchIntent.mockReturnValue(null);

    render(<JobFeedSection />);
    await screen.findByText('Set your target role first.');
    fireEvent.click(screen.getByRole('button', { name: 'Data Analyst' }));

    await waitFor(() =>
      expect(mockSaveSearchIntent).toHaveBeenCalledWith(
        expect.objectContaining({ targetRoles: ['Data Analyst'] }),
      ),
    );
  });

  it('offers only what is not already targeted, and adds to what is', async () => {
    mockSearchIntent.mockReturnValue(SENIOR_INTENT);

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    // The headline derives the same terms as the intent already set, so offering
    // it again would be offering a chip that changes nothing.
    expect(screen.queryByRole('button', { name: 'Senior AI Engineer' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Data Analyst' }));

    expect(mockSetSearchIntent).toHaveBeenCalledWith(
      expect.objectContaining({ targetRoles: ['Senior AI Engineer', 'Data Analyst'] }),
    );
  });
});

describe('changing the CV the feed matches against', () => {
  it('sends the user to the upload tab rather than duplicating it here', async () => {
    // The feed cannot be reached without a CV, so this is a swap, not an upload.
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });
    mockActiveResume.mockReturnValue(CV);
    const navigated: string[] = [];
    const listener = (event: Event) => navigated.push((event as CustomEvent<{ tab?: string }>).detail?.tab ?? '');
    window.addEventListener('watheq:navigate-tab', listener);

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    fireEvent.click(screen.getByRole('button', { name: 'Use a different CV' }));
    window.removeEventListener('watheq:navigate-tab', listener);

    expect(navigated).toEqual(['resume']);
  });
});

describe('the feed opened before any CV exists', () => {
  beforeEach(() => {
    mockListTracked.mockResolvedValue({ companies: [company], error: null });
    mockListPostings.mockResolvedValue({ postings: [posting()], error: null });
    mockActiveResume.mockReturnValue(null);
  });

  it('asks for an upload rather than offering to swap a CV that is not there', async () => {
    // The feed is reachable with no resume, so the same button is an upload here
    // and a swap once one exists. "Use a different CV" is a lie in the first case.
    mockSearchIntent.mockReturnValue(SENIOR_INTENT);

    render(<JobFeedSection />);
    await screen.findByText('Senior AI Engineer');

    expect(screen.getByRole('button', { name: 'Upload your CV' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use a different CV' })).not.toBeInTheDocument();
  });

  it('still ranks the feed from a target role with no CV at all', async () => {
    // The CV feeds two suggestion lists and nothing else. Nothing about ranking
    // depends on it, and a user who onboarded on another device has an intent
    // stored server-side with no resume in this browser.
    mockSearchIntent.mockReturnValue(SENIOR_INTENT);

    render(<JobFeedSection />);

    expect(await screen.findByRole('heading', { name: 'Senior AI Engineer' })).toBeInTheDocument();
  });

  it('points at the one thing that works when there is neither a CV nor a role', async () => {
    // No CV means no role chips to offer, so the empty state cannot just repeat
    // "set a target role" — following a company works with no intent at all.
    mockSearchIntent.mockReturnValue(null);

    render(<JobFeedSection />);
    await screen.findByText('Set your target role first.');

    expect(screen.getByText('Or follow a company above — new roles appear here as they are posted.')).toBeInTheDocument();
  });
});
