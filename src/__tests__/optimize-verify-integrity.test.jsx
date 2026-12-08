// Failing-first regression tests (Task 6): optional verification integrity.
// R1 — verify must not overwrite the generation-time improvement estimate.
// R2 — verify must not mutate store applied state (no applyAllOptimizations).
// R3 — identical optimized text + actionable edits = implementation failure, never
//      a genuine verification.
// Written as it.fails BEFORE the verify rewrite; each flips to it() when fixed.
// R4-R8 — applied-subset re-verification: the displayed post-apply score must be
// a genuine re-score of the actually-applied cards (debounced, deduped, cache-first,
// skipped for guests) and must never mutate store applied state.

import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import OptimizeSection from '../components/sections/OptimizeSection';
import { DirectionProvider } from '../components/providers/DirectionProvider';

const mockAnalyzeResumeWithAI = vi.hoisted(() => vi.fn());
const mockGetAuthHeaders = vi.hoisted(() => vi.fn(() => Promise.resolve({ Authorization: 'Bearer test-token' })));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key, options) => {
            if (typeof options === 'string') return options || key;
            if (options?.defaultValue) {
                return Object.entries(options).reduce((text, [name, value]) => (
                    name === 'defaultValue' ? text : text.replaceAll(`{{${name}}}`, String(value))
                ), options.defaultValue);
            }
            return key;
        },
        i18n: { language: 'en', changeLanguage: vi.fn() },
    }),
}));

const mockSetOptimizations = vi.fn();
const mockApplyOptimization = vi.fn();
const mockRevertOptimization = vi.fn();
const mockApplyAllOptimizations = vi.fn();
const mockSetOptimizationMetrics = vi.fn();
const mockSetCachedAssessment = vi.fn();

let mockStoreState = {};

const buildStoreState = () => ({
    originalResume: null,
    parsedResumeText: null,
    optimizations: [],
    keywordSuggestions: [],
    showOptimized: false,
    isSaudiNational: false,
    setOptimizations: mockSetOptimizations,
    applyOptimization: mockApplyOptimization,
    revertOptimization: mockRevertOptimization,
    refineOptimization: vi.fn(),
    applyAllOptimizations: mockApplyAllOptimizations,
    revertAllOptimizations: vi.fn(),
    setKeywordSuggestions: vi.fn(),
    optimizationMetrics: {
        beforeScore: null,
        afterScore: null,
        improvement: null,
        jdKeywords: [],
        matchedKeywords: [],
        reasoning: null,
        hasJobDescription: false,
        vision2030: null,
    },
    setOptimizationMetrics: mockSetOptimizationMetrics,
    resetOptimizationMetrics: vi.fn(),
    getCachedAssessment: vi.fn(() => null),
    setCachedAssessment: mockSetCachedAssessment,
    getActiveResume: vi.fn(() => null),
    baselineMatchScore: null,
    jobVariants: [],
    activeVariantId: null,
    variantRestoreNonce: 0,
    saveCurrentAsVariant: vi.fn(() => 'variant-test'),
    updateVariant: vi.fn(),
    openVariant: vi.fn(() => null),
    renameVariant: vi.fn(),
    deleteVariant: vi.fn(),
});

vi.mock('../lib/stores/resumeStore', () => {
    const mockFn = (selector) => (typeof selector === 'function' ? selector(mockStoreState) : mockStoreState);
    mockFn.getState = () => mockStoreState;
    return { useResumeStore: mockFn };
});

// Every analytics method resolves to a stable spy. The hand-listed mock broke the
// moment a test rendered in guest mode and the component reached
// trackGuestRunCompleted — a missing telemetry stub should never fail a behaviour test.
vi.mock('../services/analytics', () => {
    const spies = new Map();
    return {
        analytics: new Proxy({}, {
            get: (_target, prop) => {
                if (typeof prop !== 'string') return undefined;
                if (!spies.has(prop)) spies.set(prop, vi.fn());
                return spies.get(prop);
            },
        }),
    };
});

vi.mock('../services/api', () => ({
    refineBullet: vi.fn(),
    analyzeResumeWithAI: mockAnalyzeResumeWithAI,
}));

vi.mock('../lib/auth/authHeaders', () => ({
    getAuthHeaders: mockGetAuthHeaders,
}));

vi.mock('../hooks/useRateLimit', () => ({
    useRateLimit: () => ({ isRateLimited: false, retryAfter: null, handleError: vi.fn(() => false), clearRateLimit: vi.fn() }),
}));

vi.mock('../hooks/useUserCredits', () => ({
    useUserCredits: () => ({
        credits: { remaining: 100, total: 100, feedbackCreditsEarned: 0, referralCreditsEarned: 0, resetDate: new Date().toISOString() },
        isLoading: false,
        error: null,
        refetch: vi.fn(),
        showUpgrade: false,
        setShowUpgrade: vi.fn(),
        upgradeDismissedKey: null,
    }),
}));

vi.mock('../hooks/useAuth', () => ({
    useAuth: () => ({
        user: { id: 'test-user-123', email: 'test@example.com' },
        loading: false,
        signIn: vi.fn(),
        signUp: vi.fn(),
        signOut: vi.fn(),
        session: { access_token: 'test-token' },
    }),
}));

global.fetch = vi.fn();

const renderWithProviders = (ui) => render(<DirectionProvider>{ui}</DirectionProvider>);

const originalResumeFixture = () => ({
    basics: {
        name: 'Test User',
        label: 'Backend Engineer',
        email: 't@example.com',
        phone: '',
        summary: 'Backend engineer with five years of production API experience across payments and logistics platforms.',
        location: { city: 'Riyadh', countryCode: 'SA', region: '' },
        profiles: [],
    },
    work: [{
        name: 'Acme',
        position: 'Engineer',
        startDate: '2020',
        endDate: '2024',
        summary: '',
        highlights: [
            'Improved backend APIs with measurable latency reductions and production reliability gains.',
            'Built React dashboards for hiring managers with accessible workflows and analytics.',
        ],
    }],
    education: [],
    skills: [{ name: 'Technical', level: '', keywords: ['React', 'TypeScript', 'Node.js'] }],
    projects: [],
});

const optimizeApiResponse = (cards) => ({
    ok: true,
    json: () => Promise.resolve({
        cards,
        matchScoring: {
            beforeScore: 45,
            estimatedImprovement: 12,
            jdKeywords: ['React'],
            matchedKeywords: [],
            reasoning: 'Initial projected score',
        },
        debug: { hasJobDescription: true },
    }),
});

const parentOptimizeHandler = async () => {
    const response = await global.fetch('/optimize');
    const data = await response.json();
    mockSetOptimizations(data.cards.map((card, index) => ({
        sectionId: `${card.section.toLowerCase()}-${index}`,
        sectionType: card.section.toLowerCase(),
        original: card.exampleBefore,
        optimized: card.exampleAfter,
        applied: false,
        timestamp: new Date().toISOString(),
    })));
    mockSetOptimizationMetrics({
        beforeScore: data.matchScoring.beforeScore,
        improvement: data.matchScoring.estimatedImprovement,
        jdKeywords: data.matchScoring.jdKeywords,
        matchedKeywords: data.matchScoring.matchedKeywords,
        reasoning: data.matchScoring.reasoning,
        hasJobDescription: data.debug.hasJobDescription,
    });
};

beforeAll(() => {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query) => ({
            matches: query.includes('min-width: 768px'),
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }),
    });
    Object.defineProperty(window, 'crypto', {
        value: { randomUUID: () => 'test-session-id-' + Math.random(), subtle: webcrypto.subtle },
    });
});

beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState = buildStoreState();
    mockSetOptimizations.mockImplementation((optimizations) => {
        mockStoreState.optimizations = optimizations;
    });
    mockSetOptimizationMetrics.mockImplementation((metrics) => {
        mockStoreState.optimizationMetrics = { ...mockStoreState.optimizationMetrics, ...metrics };
    });

    Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
            getItem: vi.fn((key) => (key === 'watheq:lastJobDescription' ? 'Backend engineer role' : null)),
            setItem: vi.fn(),
            removeItem: vi.fn(),
            clear: vi.fn(),
        },
    });
});

describe('optional verification integrity (Task 6 regressions)', () => {
    const setupChangedResumeScenario = () => {
        mockStoreState.originalResume = originalResumeFixture();
        mockStoreState.parsedResumeText =
            'Original resume text with enough detailed work history and skills evidence for verification to run. '.repeat(3);
        mockStoreState.baselineMatchScore = 45;
        // The optimized view genuinely differs from the original resume.
        mockStoreState.getActiveResume = vi.fn(() => {
            const optimized = originalResumeFixture();
            optimized.basics.summary =
                'Rewritten backend engineering summary aligned to the job description with quantified payment platform impact.';
            return optimized;
        });
        global.fetch.mockResolvedValue(optimizeApiResponse([{
            section: 'Summary',
            exampleBefore: 'Backend engineer with five years of production API experience across payments and logistics platforms.',
            exampleAfter: 'Rewritten backend engineering summary aligned to the job description with quantified payment platform impact.',
        }]));
    };

    const runOptimizeAndWaitForVerify = async () => {
        // isGuestMode: this helper drives the free-preview flow, which now belongs to
        // guests only — a signed-in user gets the paid confirmation modal instead.
        renderWithProviders(<OptimizeSection isGuestMode onOptimize={parentOptimizeHandler} />);
        fireEvent.click(screen.getByRole('button', { name: /optimize/i }));
        const verify = await screen.findByRole('button', { name: /re-score all edits/i });
        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
        fireEvent.click(verify);
        await waitFor(() => {
            expect(mockAnalyzeResumeWithAI).toHaveBeenCalled();
        });
        await waitFor(() => {
            expect(screen.queryByText('Verifying...')).toBeNull();
        });
    };

    it('R1: a verified no-change score must not overwrite the improvement estimate', async () => {
        setupChangedResumeScenario();
        // Genuine re-analysis returns the same score as the baseline.
        mockAnalyzeResumeWithAI.mockResolvedValue({ score: 45, topHits: ['React'], missingKeywords: [] });

        await runOptimizeAndWaitForVerify();

        // The generation estimate (12) must survive verification; the verified
        // no-change result belongs in verifiedPotential, not in improvement.
        expect(mockStoreState.optimizationMetrics.improvement).toBe(12);
        // afterScore is a frozen legacy field — verification must not write it.
        expect(mockStoreState.optimizationMetrics.afterScore).toBeNull();
    });

    it('releases a stale verification when the suggestions change', async () => {
        setupChangedResumeScenario();
        let finish;
        mockAnalyzeResumeWithAI.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        const section = <OptimizeSection isGuestMode onOptimize={parentOptimizeHandler} />;
        const view = renderWithProviders(section);
        fireEvent.click(screen.getByRole('button', { name: /optimize/i }));
        fireEvent.click(await screen.findByRole('button', { name: /re-score all edits/i }));
        await waitFor(() => expect(mockAnalyzeResumeWithAI).toHaveBeenCalledOnce());
        mockStoreState.optimizations = mockStoreState.optimizations.map(card => ({ ...card, optimized: 'Updated summary for a different suggestion' }));
        await act(async () => finish({ score: 62 }));
        view.rerender(<DirectionProvider>{section}</DirectionProvider>);
        expect(mockSetCachedAssessment).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: /re-score all edits/i })).toBeVisible();
    });

    it('does not store a full-set verification after the job changes', async () => {
        setupChangedResumeScenario();
        let resolveVerify;
        mockAnalyzeResumeWithAI.mockReturnValueOnce(new Promise((resolve) => { resolveVerify = resolve; }));
        const props = { isGuestMode: true, onOptimize: parentOptimizeHandler,
            resumeText: mockStoreState.parsedResumeText };
        const { rerender } = renderWithProviders(<OptimizeSection {...props} jobDescription="Role A" />);
        fireEvent.click(screen.getByRole('button', { name: /optimize/i }));
        const verify = await screen.findByRole('button', { name: /re-score all edits/i });
        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
        fireEvent.click(verify);
        await waitFor(() => expect(mockAnalyzeResumeWithAI).toHaveBeenCalledTimes(1));
        rerender(<DirectionProvider><OptimizeSection {...props} jobDescription="Role B" /></DirectionProvider>);
        await act(async () => { resolveVerify({ score: 58, topHits: [], missingKeywords: [] }); });
        expect(mockStoreState.optimizationMetrics.verifiedPotential).toBeFalsy();
        expect(mockSetCachedAssessment).not.toHaveBeenCalled();
    });

    it('does not store a full-set verification after the Optimize tab unmounts', async () => {
        setupChangedResumeScenario();
        let resolveVerify;
        mockAnalyzeResumeWithAI.mockReturnValueOnce(new Promise((resolve) => { resolveVerify = resolve; }));
        const { unmount } = renderWithProviders(<OptimizeSection isGuestMode
            onOptimize={parentOptimizeHandler} jobDescription="Role A"
            resumeText={mockStoreState.parsedResumeText} />);
        fireEvent.click(screen.getByRole('button', { name: /optimize/i }));
        const verify = await screen.findByRole('button', { name: /re-score all edits/i });
        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
        fireEvent.click(verify);
        await waitFor(() => expect(mockAnalyzeResumeWithAI).toHaveBeenCalledTimes(1));
        unmount();
        await act(async () => { resolveVerify({ score: 58, topHits: [], missingKeywords: [] }); });
        expect(mockStoreState.optimizationMetrics.verifiedPotential).toBeFalsy();
        expect(mockSetCachedAssessment).not.toHaveBeenCalled();
    });

    it('R2: verification must not mutate store applied state', async () => {
        setupChangedResumeScenario();
        mockAnalyzeResumeWithAI.mockResolvedValue({ score: 52, topHits: ['React'], missingKeywords: [] });

        await runOptimizeAndWaitForVerify();

        // Pure simulation: no temporary apply-all, no per-card restore churn,
        // and therefore no showOptimized side effect to restore.
        expect(mockApplyAllOptimizations).not.toHaveBeenCalled();
    });

    it('R3: identical optimized text is an implementation failure, not a verified no-change', async () => {
        mockStoreState.originalResume = originalResumeFixture();
        mockStoreState.parsedResumeText =
            'Original resume text with enough detailed work history and skills evidence for verification to run. '.repeat(3);
        mockStoreState.baselineMatchScore = 45;
        // The "optimized" resume is byte-identical to the original — the card's
        // original text matches nothing, so nothing merges.
        mockStoreState.getActiveResume = vi.fn(() => originalResumeFixture());
        global.fetch.mockResolvedValue(optimizeApiResponse([{
            section: 'Experience',
            exampleBefore: 'A bullet that appears nowhere in this resume document at all',
            exampleAfter: 'A rewritten bullet that cannot land anywhere',
        }]));
        mockAnalyzeResumeWithAI.mockResolvedValue({ score: 45, topHits: [], missingKeywords: [] });

        renderWithProviders(<OptimizeSection isGuestMode onOptimize={parentOptimizeHandler} />);
        fireEvent.click(screen.getByRole('button', { name: /optimize/i }));
        const verify = await screen.findByRole('button', { name: /re-score all edits/i });
        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
        fireEvent.click(verify);
        await waitFor(() => {
            expect(mockSetOptimizations).toHaveBeenCalled();
        });
        await waitFor(() => {
            expect(screen.queryByText('Verifying...')).toBeNull();
        });

        // Scoring identical text would produce a fake "verified no-change" —
        // the guard must refuse to call the AI at all.
        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
        expect(mockStoreState.optimizationMetrics.verifiedPotential ?? null).toBeNull();
    });
});

describe('applied-subset re-verification (genuine post-apply score)', () => {
    const appliedSummaryCard = () => ({
        sectionId: 'summary-0',
        sectionType: 'summary',
        original: 'Backend engineer with five years of production API experience across payments and logistics platforms.',
        optimized: 'Backend engineer delivering high-throughput payment APIs with quantified latency and reliability improvements.',
        applied: true,
    });

    const setupAppliedScenario = () => {
        mockStoreState.originalResume = originalResumeFixture();
        mockStoreState.parsedResumeText =
            'Original resume text with enough detailed work history and skills evidence for verification to run. '.repeat(3);
        mockStoreState.baselineMatchScore = 45;
        mockStoreState.optimizations = [appliedSummaryCard()];
    };

    const advancePastDebounce = async () => {
        await act(async () => {
            await vi.advanceTimersByTimeAsync(2000);
        });
        // Flush the dynamic imports + async verify chain.
        await act(async () => {
            await vi.runOnlyPendingTimersAsync();
        });
    };

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('R4: an applied card waits for an explicit user action before spending a match credit', async () => {
        setupAppliedScenario();
        mockAnalyzeResumeWithAI.mockResolvedValue({ score: 58, topHits: ['React'], missingKeywords: [] });

        renderWithProviders(<OptimizeSection />);
        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();

        await advancePastDebounce();

        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: /recalculate updated score/i }));
        await act(async () => {
            // First re-check per job is free (see Item B / tryConsumeFreeAllowance),
            // so the confirm button reads "Continue (free)" rather than the paid
            // "credits.confirm.continue" copy — match either.
            fireEvent.click(screen.getByRole('button', { name: /credits\.confirm\.continue|continue \(free\)/i }));
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(mockAnalyzeResumeWithAI).toHaveBeenCalledTimes(1);
        const [mergedText, jobDescription, , options] = mockAnalyzeResumeWithAI.mock.calls[0];
        expect(options).toMatchObject({ mode: 'verify' });
        expect(jobDescription).toBe('Backend engineer role');
        // The scored text is the APPLIED merge, not the baseline resume.
        expect(mergedText).toContain('delivering high-throughput payment APIs');
        expect(mergedText).not.toContain('five years of production API experience');
        await advancePastDebounce();
        expect(mockStoreState.optimizationMetrics.verifiedApplied).toMatchObject({ score: 58, appliedCount: 1 });
        // Never mutates applied state.
        expect(mockApplyOptimization).not.toHaveBeenCalled();
        expect(mockApplyAllOptimizations).not.toHaveBeenCalled();
    });

    it('does not store an applied-subset verification after the job changes', async () => {
        setupAppliedScenario();
        let resolveVerify;
        mockAnalyzeResumeWithAI.mockReturnValueOnce(new Promise((resolve) => { resolveVerify = resolve; }));
        const { rerender } = renderWithProviders(<OptimizeSection jobDescription="Role A" />);
        await advancePastDebounce();
        fireEvent.click(screen.getByRole('button', { name: /recalculate updated score/i }));
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /credits\.confirm\.continue|continue \(free\)/i }));
            await Promise.resolve();
        });
        expect(mockAnalyzeResumeWithAI).toHaveBeenCalledTimes(1);
        rerender(<DirectionProvider><OptimizeSection jobDescription="Role B" /></DirectionProvider>);
        await act(async () => { resolveVerify({ score: 58, topHits: [], missingKeywords: [] }); });
        expect(mockStoreState.optimizationMetrics.verifiedApplied).toBeFalsy();
        expect(mockSetCachedAssessment).not.toHaveBeenCalled();
    });

    it('does not store an applied-subset verification after the Optimize tab unmounts', async () => {
        setupAppliedScenario();
        let resolveVerify;
        mockAnalyzeResumeWithAI.mockReturnValueOnce(new Promise((resolve) => { resolveVerify = resolve; }));
        const { unmount } = renderWithProviders(<OptimizeSection jobDescription="Role A" />);
        await advancePastDebounce();
        fireEvent.click(screen.getByRole('button', { name: /recalculate updated score/i }));
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /credits\.confirm\.continue|continue \(free\)/i }));
            await Promise.resolve();
        });
        expect(mockAnalyzeResumeWithAI).toHaveBeenCalledTimes(1);
        unmount();
        await act(async () => { resolveVerify({ score: 58, topHits: [], missingKeywords: [] }); });
        expect(mockStoreState.optimizationMetrics.verifiedApplied).toBeFalsy();
        expect(mockSetCachedAssessment).not.toHaveBeenCalled();
    });

    it('requests paid confirmation if another device used the free allowance', async () => {
        setupAppliedScenario();
        mockAnalyzeResumeWithAI.mockRejectedValueOnce(Object.assign(new Error('used'), { code: 'credits/free-check-unavailable' }));
        renderWithProviders(<OptimizeSection />);
        await advancePastDebounce();
        fireEvent.click(screen.getByRole('button', { name: /recalculate updated score/i }));
        fireEvent.click(screen.getByRole('button', { name: /continue \(free\)/i }));
        await advancePastDebounce();
        expect(mockAnalyzeResumeWithAI).toHaveBeenCalledOnce();
        expect(mockAnalyzeResumeWithAI.mock.calls[0][3].requireFreeVerify).toBe(true);
        expect(screen.getByRole('button', { name: 'credits.confirm.continue' })).toBeVisible();
    });

    it('shows the free confirm copy when no prior free-verify has been recorded for this job', async () => {
        setupAppliedScenario();
        mockAnalyzeResumeWithAI.mockResolvedValue({ score: 58, topHits: [], missingKeywords: [] });

        renderWithProviders(<OptimizeSection />);
        await advancePastDebounce();
        fireEvent.click(screen.getByRole('button', { name: /recalculate updated score/i }));

        expect(screen.getByRole('button', { name: /continue \(free\)/i })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^credits\.confirm\.continue$/i })).toBeNull();
    });

    it('shows the paid confirm copy once this job has already recorded a free verify', async () => {
        setupAppliedScenario();
        mockAnalyzeResumeWithAI.mockResolvedValue({ score: 58, topHits: [], missingKeywords: [] });
        window.localStorage.getItem.mockImplementation((key) => {
            if (key === 'watheq:lastJobDescription') return 'Backend engineer role';
            if (key.startsWith('watheq:freeVerifyUsed:')) return '1';
            return null;
        });

        renderWithProviders(<OptimizeSection />);
        await advancePastDebounce();
        fireEvent.click(screen.getByRole('button', { name: /recalculate updated score/i }));

        expect(screen.getByRole('button', { name: /^credits\.confirm\.continue$/i })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /continue \(free\)/i })).toBeNull();
    });

    it('R5: a confirmation request only runs one verify call for a stable applied set', async () => {
        setupAppliedScenario();
        mockAnalyzeResumeWithAI.mockResolvedValue({ score: 58, topHits: [], missingKeywords: [] });

        renderWithProviders(<OptimizeSection />);
        await advancePastDebounce();
        fireEvent.click(screen.getByRole('button', { name: /recalculate updated score/i }));
        await act(async () => {
            // First re-check per job is free (see Item B / tryConsumeFreeAllowance),
            // so the confirm button reads "Continue (free)" rather than the paid
            // "credits.confirm.continue" copy — match either.
            fireEvent.click(screen.getByRole('button', { name: /credits\.confirm\.continue|continue \(free\)/i }));
            await Promise.resolve();
            await Promise.resolve();
        });
        await advancePastDebounce();

        expect(mockAnalyzeResumeWithAI).toHaveBeenCalledTimes(1);
    });

    it('R6: a client-cache hit for the merged text writes the metric without an API call', async () => {
        setupAppliedScenario();
        mockStoreState.getCachedAssessment = vi.fn(() => ({
            score: 61,
            matchedKeywords: [],
            missingKeywords: [],
            timestamp: Date.now(),
        }));

        renderWithProviders(<OptimizeSection />);
        await advancePastDebounce();
        await advancePastDebounce();

        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
        expect(mockStoreState.optimizationMetrics.verifiedApplied).toMatchObject({ score: 61 });
    });

    it('R7: guests never trigger the applied-subset verify', async () => {
        setupAppliedScenario();

        renderWithProviders(<OptimizeSection isGuestMode />);
        await advancePastDebounce();

        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
    });

    it('R8: a missing job description reports that re-scoring is unavailable instead of spinning forever', async () => {
        setupAppliedScenario();
        Object.defineProperty(window, 'localStorage', {
            configurable: true,
            value: {
                getItem: vi.fn(() => null),
                setItem: vi.fn(),
                removeItem: vi.fn(),
                clear: vi.fn(),
            },
        });

        renderWithProviders(<OptimizeSection />);

        expect(screen.getByText(/add a job description to recalculate/i)).toBeInTheDocument();
        expect(screen.queryByText(/recalculating your score/i)).not.toBeInTheDocument();
        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
    });

    it('R9: nothing applied — no verify call, and a stale metric is cleared', async () => {
        setupAppliedScenario();
        mockStoreState.optimizations = [{ ...appliedSummaryCard(), applied: false }];
        mockStoreState.optimizationMetrics.verifiedApplied = {
            score: 58,
            baselineAtVerify: 45,
            appliedSignature: 'stale',
            verifiedAt: Date.now(),
            appliedCount: 1,
        };

        renderWithProviders(<OptimizeSection />);
        await advancePastDebounce();

        expect(mockAnalyzeResumeWithAI).not.toHaveBeenCalled();
        expect(mockStoreState.optimizationMetrics.verifiedApplied).toBeNull();
    });
});
