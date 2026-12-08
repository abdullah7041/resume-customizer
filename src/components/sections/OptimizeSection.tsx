import { formatCredits } from '@/lib/pricing/offer';
import { getPrivateSessionRevision } from '@/lib/auth/privateSession';
import { privateStorage } from '@/lib/auth/privateSession';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { GlassCard } from '../ui/GlassCard';
import { GlassButton } from '../ui/GlassButton';
import { useResumeStore, OptimizationResult } from '../../lib/stores/resumeStore';
import { analytics } from '../../services/analytics';
import { useRateLimit } from '../../hooks/useRateLimit';
import { RateLimitBanner } from '../ui/RateLimitBanner';
import {
  Sparkles,
  CheckCircle2,
  CheckCheck,
  Briefcase,
  RotateCcw,
  AlertCircle,
  Share2,
} from 'lucide-react';

const ShareScoreCard = lazy(() => import('../ui/ShareScoreCard'));
import { cn } from '../../lib/utils/cn';
import { analyzeVision2030Alignment } from '../../lib/utils/vision2030Analyzer';
import type { CategoryScoresData } from '../ScoreBreakdown';
import type { GapAnalysisItem as GapItem, HiddenMatch } from '@/types/analysis';
import { ScoreDiffBreakdown } from '../ScoreDiffBreakdown';
import { AtsExplainabilityPanel } from '../AtsExplainabilityPanel';
import type { AtsExplainabilitySource } from '../../types/explainability';
import { LoadingMessages } from '../LoadingMessages';
import { ConfirmActionModal } from '../Credits/ConfirmActionModal';
import { useUserCredits } from '../../hooks/useUserCredits';
import { getCompatibleStorageItem, setCompatibleStorageItem } from '../../lib/utils/storage-migration';
import { getActionability, isActionable, partitionOptimizations } from '@/lib/optimize/actionability';
import { mergeOptimizedResume } from '@/lib/optimize/mergeResume';
import { resolveAppliedSubsetVerification } from '@/lib/optimize/appliedSubsetVerification';
import { appliedVerificationSignature, buildScorePresentation, classifyVerifiedOutcome, verificationSignature } from '@/lib/optimize/scoreModel';
import type { AppliedVerifyStatus, VerifyAnomalyState } from '@/lib/optimize/scoreModel';
import { analyzeResumeWithAI } from '@/services/api';
import { formatResumeToText } from '@/lib/utils/resumeUtils';
import { ScoreHeader } from './optimize/ScoreHeader';
import { StrategyBlock } from './optimize/StrategyBlock';
import { JobGroupCard, QueueGroup } from './optimize/JobGroupCard';
import type { Work } from '../../types/resume';
import { JobVariantsBar } from './JobVariantsBar';
import { CharacterResultsCompanion } from '@/components/shared/CharacterResultsCompanion';
import { GuestValidationPrompt } from '@/components/Feedback/GuestValidationPrompt';
import { createAssessmentContext } from '@/lib/match/assessmentContext';
import { FEATURE_COSTS } from '@/types/credits';
import { CandidateEvidenceReport } from '@/components/sections/optimize/CandidateEvidenceReport';
import type { AssessmentRecord } from '@/types/assessment';
import type { CachedAnalysis } from '@/types/templates';
import type { EditEvidence, EvidenceInputOmissions, EvidenceSource } from '@/types/optimization-evidence';

// Key for job description in localStorage (shared with MatchSection)
const LAST_JOB_KEY = 'watheq:lastJobDescription';

// FNV-1a — fast, works with Arabic, only needs to be a stable local key (the
// server enforces the actual one-shot allowance; this just drives UI copy).
const hashJobDescription = (jobDescription: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < jobDescription.length; i += 1) {
    hash ^= jobDescription.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};

/** Local best-effort mirror of the server's one-shot free-verify allowance,
 * used only to decide the confirm modal's copy ("free" vs "2 credits") before
 * the request is made — the server is the actual source of truth and enforces
 * billing regardless of what this reads. */
const freeVerifyUsedKey = (jobDescription: string): string =>
  `watheq:freeVerifyUsed:${hashJobDescription(jobDescription.trim())}`;

// Default match score when no analysis is available (represents neutral/baseline match)
const DEFAULT_FALLBACK_SCORE = 55;

// Keyword bucket labels are now in i18n: sections.optimize.chipLabels.*

// === Types ===
// Extended interface that supports both legacy format and new OptimizationResult format
interface OptimizationCard {
  // Support both API response format and store format
  section?: string;
  sectionId?: string;
  sectionType?: 'headline' | 'summary' | 'experience' | 'skills' | 'projects' | string;
  label?: string;
  before?: string;
  after?: string;
  original?: string | string[];
  optimized?: string | string[];
  // API response format from backend
  exampleBefore?: string;
  exampleAfter?: string;
  applied?: boolean;
  index?: number;
  timestamp?: string;
  suggestion?: string;
  rationale?: string;
  issue?: string;
  evidence?: EditEvidence;
}

interface Keywords {
  add: string[];
  remove: string[];
  neutral: string[];
}

interface OptimizeSectionProps {
  isPremium?: boolean;
  optimizations?: OptimizationCard[];
  keywords?: Keywords;
  isOptimizing?: boolean;
  isCheckingQuestions?: boolean;
  onOptimize?: (mode: any, options?: { freePreview?: boolean }) => Promise<any>;
  onCopy?: (value: any) => Promise<void>;
  previewUsed?: boolean;
  onUpgrade?: () => void;
  hasMatchAnalysis?: boolean;
  onClear?: () => void;
  onExport?: (variant: any, exportMethod?: string) => Promise<void>;
  onContinueToExport?: () => void;
  canExport?: boolean;
  // Optional: can pass resume text directly or use store
  resumeText?: string | null;
  jobDescription?: string;
  assessmentCurrent?: boolean;
  assessmentKey?: string;
  // Pipeline integration
  activeJobApplicationId?: string | null;
  pendingAttachment?: { filePath: string; fileName: string } | null;
  onMarkApplied?: () => void;
  onAttachExport?: () => void;
  hasExportedForActiveJob?: boolean;
  isGuestMode?: boolean;
  onRequireSignIn?: () => void;
  protectedActionMessage?: string;
  reviewSectionIds?: string[];
}

const emptyKeywords = { add: [], remove: [], neutral: [] };
const FREE_OPTIMIZE_STORAGE_KEY = 'watheq:freeOptimizeRuns';
const FREE_OPTIMIZE_LEGACY_KEY = 'watheq:freeOptimizeUsed';
const MAX_FREE_OPTIMIZE_RUNS = 3;
const REFINABLE_SECTIONS = new Set(['summary', 'headline', 'experience', 'projects', 'education']);

const getFreeOptimizeRunCount = (): number => {
  if (typeof window === 'undefined') return 0;

  const storedCount = privateStorage.getItem(FREE_OPTIMIZE_STORAGE_KEY);
  if (storedCount !== null) {
    const parsedCount = Number.parseInt(storedCount, 10);
    return Number.isFinite(parsedCount) && parsedCount >= 0 ? parsedCount : 0;
  }

  return privateStorage.getItem(FREE_OPTIMIZE_LEGACY_KEY) === 'true' ? 1 : 0;
};

const hasFreePreviewRun = () => getFreeOptimizeRunCount() < MAX_FREE_OPTIMIZE_RUNS;

const markFreePreviewUsed = () => {
  if (typeof window === 'undefined') return;
  privateStorage.setItem(FREE_OPTIMIZE_STORAGE_KEY, String(getFreeOptimizeRunCount() + 1));
};

const finiteScore = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const score = Number(value);
  if (!Number.isFinite(score)) return null;
  return Math.max(0, Math.min(100, Math.round(score)));
};

// Normalize optimization data to handle all API formats:
// - Backend returns: exampleBefore/exampleAfter
// - Legacy format: before/after  
// - Store format: original/optimized
export const normalizeOptimization = (opt: OptimizationCard, index: number): OptimizationResult => {
  // Always include index in sectionId to prevent duplicate React keys
  // when multiple optimizations have the same section name (e.g., "Experience")
  const baseSection = opt.sectionType || opt.section || 'general';

  const originalContent = opt.original ?? opt.exampleBefore ?? opt.before ?? '';
  const optimizedContent = opt.optimized ?? opt.exampleAfter ?? opt.after ?? '';

  return {
    sectionId: opt.sectionId || `${baseSection.toLowerCase()} -${index} `,
    sectionType: baseSection.toLowerCase() as OptimizationResult['sectionType'],
    original: originalContent,
    optimized: optimizedContent,
    applied: opt.applied ?? false,
    timestamp: new Date().toISOString(),
    rationale: opt.rationale ?? opt.suggestion,
    issue: opt.issue,
    evidence: opt.evidence,
  };
};


export function OptimizeSection({
  isPremium = false,
  optimizations: propOptimizations,
  keywords = emptyKeywords,
  isOptimizing: propIsOptimizing = false,
  isCheckingQuestions = false,
  onOptimize: propOnOptimize,
  onCopy,
  previewUsed = false,
  onUpgrade,
  hasMatchAnalysis: propHasMatchAnalysis = false,
  onClear,
  onExport,
  onContinueToExport,
  canExport = false,
  resumeText: propResumeText,
  jobDescription: propJobDescription,
  assessmentCurrent = true,
  assessmentKey,
  activeJobApplicationId,
  pendingAttachment,
  onMarkApplied,
  onAttachExport,
  hasExportedForActiveJob = false,
  isGuestMode = false,
  reviewSectionIds = [],
}: OptimizeSectionProps) {
  const { t, i18n } = useTranslation();
  const isArabic = i18n.language === 'ar';
  const { isRateLimited, retryAfter, clearRateLimit } = useRateLimit();

  // Get data from store
  const originalResume = useResumeStore((state) => state.originalResume);
  const parsedResumeText = useResumeStore((state) => state.parsedResumeText);
  const storeOptimizations = useResumeStore((state) => state.optimizations);
  const setOptimizations = useResumeStore((state) => state.setOptimizations);
  const applyOptimization = useResumeStore((state) => state.applyOptimization);
  const applyAllOptimizations = useResumeStore((state) => state.applyAllOptimizations);
  const revertOptimization = useResumeStore((state) => state.revertOptimization);
  const revertAllOptimizations = useResumeStore((state) => state.revertAllOptimizations);
  const refineOptimization = useResumeStore((state) => state.refineOptimization);
  const confirmOptimization = useResumeStore((state) => state.confirmOptimization);
  const editOptimization = useResumeStore((state) => state.editOptimization);
  const storedEvidenceSources = useResumeStore((state) => state.evidenceSources);
  const keywordSuggestions = useResumeStore((state) => state.keywordSuggestions);
  const storedOptimizationMetrics = useResumeStore((state) => state.optimizationMetrics);
  const setOptimizationMetrics = useResumeStore((state) => state.setOptimizationMetrics);
  const resetOptimizationMetrics = useResumeStore((state) => state.resetOptimizationMetrics);
  const getCachedAssessment = useResumeStore((state) => state.getCachedAssessment);
  const baselineMatchScore = useResumeStore((state) => state.baselineMatchScore);
  const variantRestoreNonce = useResumeStore((state) => state.variantRestoreNonce);
  const optimizeRun = useResumeStore((state) => state.optimizeRun);
  const evidenceData = assessmentCurrent && optimizeRun && assessmentKey && optimizeRun.assessment?.context.key === assessmentKey
    ? optimizeRun.data as { evidenceSources?: EvidenceSource[]; evidenceInputOmissions?: EvidenceInputOmissions } | null
    : null;
  const evidenceSources = storedEvidenceSources;
  const omissions = evidenceData?.evidenceInputOmissions;

  // Use props or store
  const resumeText = propResumeText || parsedResumeText;
  const jobDescription = propJobDescription ?? (typeof window !== 'undefined' ? getCompatibleStorageItem(LAST_JOB_KEY) || '' : '');
  const hasResume = Boolean(originalResume || resumeText);
  const showingEdits = useResumeStore(state => state.showOptimized);
  const isSaudiNational = useResumeStore(state => state.isSaudiNational);
  const assessmentText = useMemo(() => {
    if (!showingEdits || !originalResume) return resumeText ?? '';
    return formatResumeToText(mergeOptimizedResume(originalResume, storeOptimizations, { isSaudiNational }).resume);
  }, [showingEdits, originalResume, resumeText, storeOptimizations, isSaudiNational]);
  const refreshKey = JSON.stringify([assessmentText, jobDescription, i18n.language, showingEdits, variantRestoreNonce, getPrivateSessionRevision()]);
  const latestRefreshKey = useRef(refreshKey);
  latestRefreshKey.current = refreshKey;
  const refreshing = useRef(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [refreshFailure, setRefreshFailure] = useState<string | null>(null);
  const [refreshed, setRefreshed] = useState<{ key: string; record: AssessmentRecord<{ score: number }> } | null>(null);
  const refreshRecord = refreshed?.key === refreshKey ? refreshed.record : null;

  async function refreshAssessment() {
    if (refreshing.current || !assessmentText.trim() || !jobDescription.trim()) return;
    refreshing.current = true;
    setRefreshBusy(true);
    setRefreshFailure(null);
    const session = getPrivateSessionRevision();
    const current = () => mounted.current && refreshKey === latestRefreshKey.current && session === getPrivateSessionRevision();
    try {
      const context = await createAssessmentContext({
        resumeText: assessmentText, jobDescription, language: isArabic ? 'ar' : 'en',
        kind: 'match', isOptimized: showingEdits, rubricVersion: 'match-v1',
      });
      if (!current()) return;
      const pendingKey = `watheq:assessment-refresh:${context.resumeFingerprint}:${context.jobFingerprint}:${context.language}`;
      const requestId = privateStorage.getItem(pendingKey) ?? crypto.randomUUID();
      privateStorage.setItem(pendingKey, requestId);
      const result = await analyzeResumeWithAI(assessmentText, jobDescription, context.language, {
        mode: 'verify', freePreview: isGuestMode, refreshRequestId: requestId,
      });
      if (!current()) return;
      privateStorage.removeItem(pendingKey);
      setRefreshed({ key: refreshKey, record: { context, requestId, jobSnapshot: jobDescription,
        createdAt: new Date().toISOString(), result: { score: result.score } } });
    } catch {
      if (current()) setRefreshFailure(refreshKey);
    } finally {
      refreshing.current = false;
      if (mounted.current) setRefreshBusy(false);
    }
  }
  const optimizationMetrics = useMemo(() => assessmentCurrent ? storedOptimizationMetrics : ({
    ...storedOptimizationMetrics,
    beforeScore: null, afterScore: null, improvement: null,
    verifiedPotential: null, verifiedApplied: null,
    jdKeywords: [], matchedKeywords: [], reasoning: null,
    gapAnalysis: [], categoryScores: null, positionSuggestion: null,
  }), [assessmentCurrent, storedOptimizationMetrics]);
  const verificationInputKey = JSON.stringify([resumeText ?? '', jobDescription, i18n.language, variantRestoreNonce]);
  const latestVerificationInputKey = useRef(verificationInputKey);
  latestVerificationInputKey.current = verificationInputKey;
  const fullVerifyRequest = useRef<string | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      fullVerifyRequest.current = null;
      appliedVerifyInFlightRef.current = null;
    };
  }, []);

  const [viewMode, setViewMode] = useState<'split' | 'diff'>('split');
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
  const [compareMode, setCompareMode] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showAppliedVerifyConfirm, setShowAppliedVerifyConfirm] = useState(false);
  const [appliedVerifyIsFree, setAppliedVerifyIsFree] = useState(true);
  const [isAutoVerifying, setIsAutoVerifying] = useState(false);
  const [showShareCard, setShowShareCard] = useState(false);
  const [guestValidationJobDescription, setGuestValidationJobDescription] = useState<string | null>(null);
  const [verifyAnomaly, setVerifyAnomaly] = useState<VerifyAnomalyState | null>(null);
  const [verifyRetryUsed, setVerifyRetryUsed] = useState(false);
  // Applied-subset re-verification lifecycle + the signature currently in flight
  // (dedupe: one stable applied set triggers at most one verify call).
  const [appliedVerifyState, setAppliedVerifyState] = useState<Exclude<AppliedVerifyStatus, 'guest'>>('idle');
  const appliedVerifyInFlightRef = useRef<{ signature: string; id: string } | null>(null);
  const [scoreHeaderExpanded, setScoreHeaderExpanded] = useState(false);
  const [expandedScoreCategories, setExpandedScoreCategories] = useState<Set<keyof CategoryScoresData>>(new Set());
  const [strategyExpanded, setStrategyExpanded] = useState(false);
  const [queueFilter, setQueueFilter] = useState<'all' | 'pending' | 'applied'>('all');
  useEffect(() => {
    if (!reviewSectionIds.length) return;
    setQueueFilter('applied');
    setExpandedCards((current) => new Set([...current, ...reviewSectionIds]));
  }, [reviewSectionIds]);
  // Single-bullet correction loop: which card has its refine input open, the
  // instruction text, which card is mid-request, and any per-refine error.
  const [refiningCardId, setRefiningCardId] = useState<string | null>(null);
  const [refineInstruction, setRefineInstruction] = useState('');
  const [refineLoadingId, setRefineLoadingId] = useState<string | null>(null);
  const [refineError, setRefineError] = useState<string | null>(null);
  const { credits: _credits, isLoading: creditsLoading, refetch: refetchCredits } = useUserCredits();
  const previousVerificationInputKey = useRef(verificationInputKey);
  useLayoutEffect(() => {
    if (previousVerificationInputKey.current === verificationInputKey) return;
    previousVerificationInputKey.current = verificationInputKey;
    fullVerifyRequest.current = null;
    appliedVerifyInFlightRef.current = null;
    setIsAutoVerifying(false);
    setVerifyAnomaly(null);
    setAppliedVerifyState('idle');
  }, [verificationInputKey]);

  // Sync prop optimizations to store when they change
  // IMPORTANT: Merge with existing store state to preserve applied flags
  useEffect(() => {
    if (propOptimizations && propOptimizations.length > 0) {
      const existingOptimizations = storeOptimizations;

      const normalized = propOptimizations.map((opt, index) => {
        const normalizedOpt = normalizeOptimization(opt, index);

        // Check if this optimization already exists in store
        const existingOpt = existingOptimizations.find(
          (e) => e.sectionId === normalizedOpt.sectionId ||
            (e.sectionType === normalizedOpt.sectionType &&
              e.original === normalizedOpt.original)
        );

        // An old job can reuse a section ID or source sentence. Its applied flag
        // belongs to its exact assessment and proposal, not to the new card.
        if (assessmentKey && existingOpt?.assessmentKey === assessmentKey &&
          existingOpt.sectionType === normalizedOpt.sectionType &&
          JSON.stringify(existingOpt.original) === JSON.stringify(normalizedOpt.original) &&
          JSON.stringify(existingOpt.optimized) === JSON.stringify(normalizedOpt.optimized)) {
          return {
            ...normalizedOpt,
            assessmentKey,
            applied: existingOpt.applied,
            evidence: existingOpt.evidence,
            confirmation: existingOpt.confirmation,
            mergeStatus: existingOpt.mergeStatus,
          };
        }

        return { ...normalizedOpt, assessmentKey };
      });

      // Only update if there are actual differences to avoid infinite loops
      const hasChanges = normalized.some((opt, i) => {
        const existing = existingOptimizations[i];
        if (!existing) return true;
        return opt.sectionId !== existing.sectionId ||
          opt.original !== existing.original ||
          opt.optimized !== existing.optimized ||
          opt.assessmentKey !== existing.assessmentKey ||
          opt.applied !== existing.applied ||
          JSON.stringify(opt.evidence) !== JSON.stringify(existing.evidence);
      }) || normalized.length !== existingOptimizations.length;

      if (hasChanges) {
        setOptimizations(normalized);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propOptimizations, assessmentKey]); // setOptimizations and storeOptimizations intentionally excluded to prevent infinite loop

  // Always use store optimizations (props are synced to store via useEffect above)
  const optimizations = storeOptimizations;
  const originalCacheInputKey = JSON.stringify([resumeText ?? '', jobDescription, i18n.language]);
  const [originalCachedAssessment, setOriginalCachedAssessment] = useState<{
    inputKey: string; analysis: CachedAnalysis | null;
  } | null>(null);
  const currentOriginalCache = originalCachedAssessment?.inputKey === originalCacheInputKey
    ? originalCachedAssessment.analysis : null;
  useEffect(() => {
    let active = true;
    if (!resumeText || !jobDescription) return () => { active = false; };
    void createAssessmentContext({ resumeText, jobDescription,
      language: i18n.language === 'ar' ? 'ar' : 'en', kind: 'match', isOptimized: false,
      rubricVersion: 'match-v1' }).then(context => {
      if (active) setOriginalCachedAssessment({ inputKey: originalCacheInputKey,
        analysis: getCachedAssessment(context) });
    }).catch(() => { /* A failed identity check cannot admit an old score. */ });
    return () => { active = false; };
  }, [resumeText, jobDescription, i18n.language, originalCacheInputKey, getCachedAssessment]);
  const isOptimizing = propIsOptimizing;
  const isBusy = isOptimizing || isCheckingQuestions;

  // Generate sessionId if we have optimizations but no sessionId yet
  // This ensures feedback buttons appear for optimizations loaded from storage
  useEffect(() => {
    if (optimizations.length > 0 && !sessionId) {
      setSessionId(crypto.randomUUID());
    }
  }, [optimizations.length, sessionId]);

  // When a saved job variant is REOPENED (store bumps variantRestoreNonce), drop
  // per-run ephemeral UI state so the reopened variant shows its own snapshot —
  // not the previous run's feedback session or anomaly banner. The verified
  // potential itself lives in optimizationMetrics.verifiedPotential, which the
  // variant snapshot carries, so nothing score-related needs resetting here.
  useEffect(() => {
    setVerifyAnomaly(null);
    setSessionId(null);
  }, [variantRestoreNonce]);

  // Rerun Vision 2030 analysis on mount if optimizations exist but vision2030 data is missing
  // This happens when the user refreshes the page and optimizationMetrics is restored but vision2030 was calculated client-side
  useEffect(() => {
    if (assessmentCurrent && optimizations.length > 0 && !optimizationMetrics.vision2030 && (resumeText || originalResume)) {
      const textToAnalyze = resumeText || JSON.stringify(originalResume);
      if (textToAnalyze) {
        const vision2030Analysis = analyzeVision2030Alignment(textToAnalyze, isArabic ? 'ar' : 'en');

        const primarySectorData = vision2030Analysis.sectorBreakdown.find(s => s.matchedCount > 0);
        const primarySector = primarySectorData ? {
          id: primarySectorData.sectorId,
          nameEn: primarySectorData.sectorNameEn,
          nameAr: primarySectorData.sectorNameAr,
          icon: primarySectorData.icon,
        } : null;

        const secondarySectors = vision2030Analysis.sectorBreakdown
          .filter(s => s.matchedCount > 0 && s.sectorId !== primarySectorData?.sectorId)
          .slice(0, 2)
          .map(s => ({
            id: s.sectorId,
            nameEn: s.sectorNameEn,
            nameAr: s.sectorNameAr,
            icon: s.icon,
          }));

        const detectedCareer = vision2030Analysis.detectedCareer ? {
          nameEn: vision2030Analysis.detectedCareer.archetypeNameEn,
          nameAr: vision2030Analysis.detectedCareer.archetypeNameAr,
        } : null;

        setOptimizationMetrics({
          vision2030: {
            overallScore: vision2030Analysis.overallScore,
            primarySector,
            secondarySectors,
            matchedSkillsCount: vision2030Analysis.matchedSkills.length,
            topMatchedSkills: vision2030Analysis.matchedSkills.slice(0, 5).map(s => s.skillNameEn),
            detectedCareer,
          },
        });
      }
    }
  }, [assessmentCurrent, optimizations.length, optimizationMetrics.vision2030, resumeText, originalResume, isArabic, setOptimizationMetrics]);

  // Restore beforeScore from cache on mount if optimizations exist but score is missing
  // This happens when page loads with persisted optimizations but beforeScore wasn't saved
  useEffect(() => {
    if (assessmentCurrent && optimizations.length > 0 && finiteScore(optimizationMetrics.beforeScore) === null) {
      const cachedScore = finiteScore(currentOriginalCache?.score);
      if (cachedScore !== null) setOptimizationMetrics({ beforeScore: cachedScore, hasJobDescription: true });
    }
  }, [assessmentCurrent, optimizations.length, optimizationMetrics.beforeScore, currentOriginalCache, setOptimizationMetrics]);


  // Memoize keyword buckets - use store or props
  const keywordBuckets = useMemo(() => {
    // If store has keyword suggestions, transform them
    if (keywordSuggestions.length > 0) {
      const buckets: { add: string[]; neutral: string[]; remove: string[] } = { add: [], neutral: [], remove: [] };
      for (const k of keywordSuggestions) {
        if (k.category === 'add') buckets.add.push(k.keyword);
        else if (k.category === 'keep') buckets.neutral.push(k.keyword);
        else if (k.category === 'deemphasize') buckets.remove.push(k.keyword);
      }
      return buckets;
    }
    return {
      add: keywords?.add ?? [],
      remove: keywords?.remove ?? [],
      neutral: keywords?.neutral ?? [],
    };
  }, [keywords, keywordSuggestions]);

  // Calculate results summary data using API-provided metrics
  const resultsSummaryData = useMemo(() => {
    // Group by section
    const scoreOptimizations = assessmentCurrent ? optimizations : [];
    const bySection = scoreOptimizations.reduce((acc, opt) => {
      const section = opt.sectionType || 'general';
      if (!acc[section]) {
        acc[section] = { section, count: 0, applied: 0 };
      }
      acc[section].count++;
      if (opt.applied) acc[section].applied++;
      return acc;
    }, {} as Record<string, { section: string; count: number; applied: number }>);

    const cachedAnalysis = currentOriginalCache;
    const currentBaseline = assessmentCurrent ? finiteScore(baselineMatchScore) : null;

    // Priority: current Match baseline, current metrics, exact-context cache, placeholder.
    // Baseline score is the source of truth - it's stored on first analysis and never changes unless user uploads a new resume
    const beforeScore = currentBaseline ??
      finiteScore(optimizationMetrics.beforeScore) ??
      finiteScore(cachedAnalysis?.score) ??
      DEFAULT_FALLBACK_SCORE;

    // Track if we're using placeholder/fallback values (Bug Fix: Make fake scores obvious)
    const isPlaceholderScore = currentBaseline === null &&
      finiteScore(cachedAnalysis?.score) === null &&
      finiteScore(optimizationMetrics.beforeScore) === null;

    // One explicit score model for every consumer (ScoreHeader, ScoreDiffBreakdown,
    // companion, share card): baseline / applied-only projection / potential
    // estimate / verified all-actionable potential, with display states A-E.
    // The projection numerator and denominator count ACTIONABLE cards only.
    const presentation = buildScorePresentation({
      optimizations: scoreOptimizations,
      baselineScore: isPlaceholderScore ? null : beforeScore,
      improvement: optimizationMetrics.improvement ?? null,
      verifiedPotential: optimizationMetrics.verifiedPotential,
      verifiedApplied: optimizationMetrics.verifiedApplied,
      resumeText: resumeText ?? '',
      jobDescription,
    });

    return {
      beforeScore,
      presentation,
      optimizationsBySection: Object.values(bySection),
      keywordsAdded: keywordBuckets.add,
      keywordsFromJD: optimizationMetrics.jdKeywords,
      matchedKeywords: optimizationMetrics.matchedKeywords,
      reasoning: optimizationMetrics.reasoning,
      // Check if job description exists from API or localStorage
      hasJobDescription: optimizationMetrics.hasJobDescription || Boolean(jobDescription.trim()),
      vision2030: optimizationMetrics.vision2030,
      // Bug Fix: Expose placeholder status to UI
      isPlaceholderScore,
    };
  }, [assessmentCurrent, optimizations, keywordBuckets, optimizationMetrics, resumeText, currentOriginalCache, baselineMatchScore, jobDescription]);

  const presentation = resultsSummaryData.presentation;

  const verifyOptimizedResume = async (jobDescription: string, beforeScore: number, options?: { freePreview?: boolean }) => {
    if (!jobDescription.trim()) return;

    const requestId = crypto.randomUUID();
    fullVerifyRequest.current = requestId;
    const inputKey = latestVerificationInputKey.current;
    const cardSignature = verificationSignature(
      partitionOptimizations(useResumeStore.getState().optimizations).actionable,
      resumeText ?? '', jobDescription,
    );
    const isCurrent = () => mounted.current && fullVerifyRequest.current === requestId &&
      latestVerificationInputKey.current === inputKey &&
      verificationSignature(partitionOptimizations(useResumeStore.getState().optimizations).actionable,
        resumeText ?? '', jobDescription) === cardSignature;

    try {
      setIsAutoVerifying(true);
      setVerifyAnomaly(null);

      // Pure simulation: build the hypothetical "all ACTIONABLE suggestions
      // applied" resume without touching store state — recommendation-only cards
      // (skills/certifications) never participate, and because nothing is mutated
      // there is no applied-state or showOptimized restore dance afterwards.
      const storeState = useResumeStore.getState();
      const { actionable } = partitionOptimizations(storeState.optimizations);
      if (!storeState.originalResume || actionable.length === 0) return;

      const hypothetical = storeState.optimizations.map((o) => ({ ...o, applied: isActionable(o) }));
      const { resume: optimizedResume, diagnostics } = mergeOptimizedResume(
        storeState.originalResume,
        hypothetical,
        { isSaudiNational: storeState.isSaudiNational },
      );
      const { resume: baselineResume } = mergeOptimizedResume(
        storeState.originalResume,
        [],
        { isSaudiNational: storeState.isSaudiNational },
      );

      // Give AI a realistic plain text string (what ATS sees) instead of structured JSON
      // to prevent artificially inflated scores.
      const optimizedText = formatResumeToText(optimizedResume);
      const baselineText = formatResumeToText(baselineResume);
      const sourceTextLength = (resumeText || JSON.stringify(originalResume ?? '')).length;
      const minimumLength = Math.max(200, sourceTextLength * 0.5);

      if (optimizedText.length < minimumLength) {
        console.warn(`[OptimizeSection] verify skipped: optimized text too short (${optimizedText.length} chars)`);
        setVerifyAnomaly({ kind: 'too_short', rawScore: null, textLength: optimizedText.length });
        return;
      }

      // Material-difference guard: if applying every actionable suggestion does not
      // change the formatted text, the suggestions failed to merge — scoring the
      // identical text would fabricate a "verified no-change". That is an
      // implementation failure to surface, never a role-fit conclusion.
      const normalizeWs = (text: string) => text.replace(/\s+/g, ' ').trim();
      if (normalizeWs(optimizedText) === normalizeWs(baselineText)) {
        console.warn(`[OptimizeSection] verify skipped: optimized text identical to baseline (${diagnostics.failedCount} merge failures)`);
        setVerifyAnomaly({
          kind: 'no_text_change',
          rawScore: null,
          textLength: optimizedText.length,
          mergeFailedCount: diagnostics.failedCount,
        });
        return;
      }

      const context = await createAssessmentContext({ resumeText: optimizedText, jobDescription,
        language: i18n.language === 'ar' ? 'ar' : 'en', kind: 'match', isOptimized: true,
        rubricVersion: 'match-v1' });
      if (!isCurrent()) return;

      const cached = getCachedAssessment(context);
      const result = cached ?? await analyzeResumeWithAI(optimizedText, jobDescription, i18n.language, {
        mode: 'verify',
        ...(options?.freePreview ? { freePreview: true } : {}),
      });
      if (!isCurrent()) return;

      if (!cached && !options?.freePreview) void refetchCredits();
      const verifiedResultScore = finiteScore(result?.score);
      if (verifiedResultScore !== null) {
        if (verifiedResultScore < beforeScore - 25) {
          console.warn(`[OptimizeSection] verify anomaly: raw score ${result?.score}, optimized text length ${optimizedText.length}`);
          setVerifyAnomaly({ kind: 'anomalous_drop', rawScore: verifiedResultScore, textLength: optimizedText.length });
          return;
        }

        // The verified score is the ALL-ACTIONABLE-SUGGESTIONS potential — a
        // target, never the current resume's score. It lives in its own field so
        // it can never overwrite the generation-time improvement estimate, and its
        // signature drops it automatically if the card set / resume / JD change.
        setOptimizationMetrics({
          verifiedPotential: {
            score: verifiedResultScore,
            baselineAtVerify: beforeScore,
            signature: verificationSignature(actionable, resumeText ?? '', jobDescription),
            verifiedAt: Date.now(),
            outcome: classifyVerifiedOutcome(verifiedResultScore, beforeScore),
          },
        });
        // Cache this score only for the exact optimized-text assessment.
        if (!cached) useResumeStore.getState().setCachedAssessment(context, {
          score: verifiedResultScore,
          matchedKeywords: ('topHits' in result && result.topHits) || [],
          missingKeywords: result.missingKeywords || [],
        });
      }
    } catch {
      if (!isCurrent()) return;
      // Optional verification is non-fatal - optimization still succeeds
      console.warn('[OptimizeSection] Optional verification failed (non-fatal)');
      setVerifyAnomaly({ kind: 'error', rawScore: null, textLength: 0 });
    } finally {
      if (mounted.current && fullVerifyRequest.current === requestId) setIsAutoVerifying(false);
    }
  };

  const retryVerifyOptimizedResume = async () => {
    if (verifyRetryUsed) return;
    setVerifyRetryUsed(true);
    await verifyOptimizedResume(jobDescription, resultsSummaryData.beforeScore, { freePreview: isGuestMode });
  };

  // Cache checks are safe to run automatically. A cache miss only reaches the
  // billed verify endpoint after the user confirms the re-score action.
  const resolveAppliedSubsetScore = async (signature: string, allowNetwork: boolean, requireFreeVerify = false) => {
    const storeState = useResumeStore.getState();
    if (storeState.optimizationMetrics.verifiedApplied?.appliedSignature === signature) return;
    if (appliedVerifyInFlightRef.current?.signature === signature) return;

    const requestId = crypto.randomUUID();
    const inputKey = latestVerificationInputKey.current;
    appliedVerifyInFlightRef.current = { signature, id: requestId };
    const isCurrent = () => mounted.current && appliedVerifyInFlightRef.current?.id === requestId &&
      latestVerificationInputKey.current === inputKey &&
      appliedVerificationSignature(partitionOptimizations(useResumeStore.getState().optimizations).actionable,
        resumeText ?? '', jobDescription) === signature;
    try {
      const outcome = await resolveAppliedSubsetVerification({
        originalResume: storeState.originalResume,
        optimizations: storeState.optimizations,
        isSaudiNational: storeState.isSaudiNational,
        sourceResumeText: resumeText ?? '',
        jobDescription,
        language: i18n.language,
        getCachedAssessment: storeState.getCachedAssessment,
        setCachedAssessment: storeState.setCachedAssessment,
        isCurrent,
        allowNetwork,
        requireFreeVerify,
      });
      if (!isCurrent()) return;

      if (outcome.status === 'verified') {
        if (outcome.source === 'network' && typeof window !== 'undefined') {
          // The one-shot allowance has now been attempted for this job either
          // way (granted or already used) — the next re-score will be billed.
          setCompatibleStorageItem(freeVerifyUsedKey(jobDescription), '1');
        }
        setOptimizationMetrics({
          verifiedApplied: {
            score: outcome.score,
            baselineAtVerify: resultsSummaryData.beforeScore,
            appliedSignature: signature,
            verifiedAt: Date.now(),
            appliedCount: outcome.appliedCount,
          },
        });
        setAppliedVerifyState('idle');
      } else if (outcome.status === 'requires_payment') {
        setAppliedVerifyState('ready');
        setAppliedVerifyIsFree(false);
        setShowAppliedVerifyConfirm(true);
      } else if (outcome.status !== 'outdated') {
        setAppliedVerifyState(outcome.status);
      }
    } catch {
      if (!isCurrent()) return;
      console.warn('[OptimizeSection] Applied-subset verify failed (non-fatal)');
      setAppliedVerifyState('failed');
    } finally {
      if (appliedVerifyInFlightRef.current?.id === requestId) {
        appliedVerifyInFlightRef.current = null;
      }
    }
  };

  const jobDescriptionForVerify = jobDescription;
  const liveAppliedSignature = useMemo(() => {
    const { actionable } = partitionOptimizations(optimizations);
    return appliedVerificationSignature(actionable, resumeText ?? '', jobDescriptionForVerify);
  }, [optimizations, resumeText, jobDescriptionForVerify]);

  const appliedCountForVerify = presentation.counts.actionableApplied;
  const appliedScoreResolved = presentation.verifiedAppliedScore !== null;
  const fullSetOutcomeSettled = presentation.verifiedOutcome === 'no_change'
    || presentation.verifiedOutcome === 'decreased';
  const staleVerifiedApplied = optimizationMetrics.verifiedApplied ?? null;

  useEffect(() => {
    if (!assessmentCurrent) return;
    // Guests keep the estimate display — the verify endpoint requires auth.
    if (isGuestMode) return;
    if (isAutoVerifying) return;
    if (appliedCountForVerify === 0) {
      // Nothing applied: current score IS the baseline again — drop the metric.
      if (staleVerifiedApplied) setOptimizationMetrics({ verifiedApplied: null });
      setAppliedVerifyState('idle');
      return;
    }
    if (!jobDescriptionForVerify.trim() || !originalResume) {
      setAppliedVerifyState('unavailable');
      return;
    }
    // Already covered by a signature-valid re-score (applied-subset or, when
    // all cards are applied, the full-set verification via the score model).
    if (appliedScoreResolved) {
      setAppliedVerifyState('idle');
      return;
    }
    // A verified full-set no-change/decrease verdict governs the header —
    // re-scoring a subset of edits that verifiably do not move the score
    // would spend credits to confirm the same banner.
    if (fullSetOutcomeSettled) return;

    // Do not make a network request here: a verify request consumes a credit.
    // The resolver will still settle a cache hit, or expose a ready CTA.
    setAppliedVerifyState('pending');
    const timeoutId = window.setTimeout(() => {
      void resolveAppliedSubsetScore(liveAppliedSignature, false);
    }, 1800);
    return () => window.clearTimeout(timeoutId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- signature + gates fully describe when a re-score is owed
  }, [assessmentCurrent, liveAppliedSignature, appliedCountForVerify, appliedScoreResolved, fullSetOutcomeSettled, isGuestMode, isAutoVerifying, jobDescriptionForVerify, originalResume]);

  const appliedVerifyStatus: AppliedVerifyStatus = isGuestMode && appliedCountForVerify > 0
    ? 'guest'
    : appliedVerifyState;

  const requestAppliedVerification = () => {
    if (!assessmentCurrent) return;
    const alreadyUsed = typeof window !== 'undefined'
      && Boolean(getCompatibleStorageItem(freeVerifyUsedKey(jobDescriptionForVerify)));
    setAppliedVerifyIsFree(!alreadyUsed);
    setShowAppliedVerifyConfirm(true);
  };

  const confirmAppliedVerification = async () => {
    if (!assessmentCurrent) return;
    setShowAppliedVerifyConfirm(false);
    setAppliedVerifyState('pending');
    await resolveAppliedSubsetScore(liveAppliedSignature, true, appliedVerifyIsFree);
    void refetchCredits();
  };

  // Explainability source for the Optimize tab — rebuilt from the ORIGINAL
  // cached match analysis (survives refresh) plus optimize-side gaps. No fetch,
  // no scoring; everything here already exists in the store.
  const optimizeExplainabilitySource: AtsExplainabilitySource = useMemo(() => {
    const cached = currentOriginalCache;
    return {
      matchedKeywords: cached?.matchedKeywords ?? optimizationMetrics.matchedKeywords ?? [],
      missingKeywords: cached?.missingKeywords ?? [],
      categoryScores: (cached?.categoryScores ?? optimizationMetrics.categoryScores ?? null) as AtsExplainabilitySource['categoryScores'],
      realityCheck: cached?.strategicRealityCheck ?? null,
      gapAnalysis: optimizationMetrics.gapAnalysis ?? [],
    };
  }, [currentOriginalCache, optimizationMetrics]);

  // Generate optimizations from API
  const handleGenerateActual = async (options?: { freePreview?: boolean }) => {
    // If parent provided handler, use that
    if (propOnOptimize) {
      const result = await propOnOptimize('auto', options);
      if (result === null) return result;

      setVerifyAnomaly(null);
      setVerifyRetryUsed(false);

      if (options?.freePreview) markFreePreviewUsed();

      if (isGuestMode) {
        analytics.trackGuestRunCompleted({
          attempt: getFreeOptimizeRunCount(),
          appliedCount: 0,
        });
      }
      return result;
    }
      // Capture category scores from API response — only as fallback
      // When a match analysis has already run, its category scores (displayed in
      // MatchSection) are authoritative. The optimize API's scores come from a
      // different AI call and can diverge significantly.
  };

  // Wrapper function that shows confirmation modal first
  const handleGenerate = () => {
    // The free preview belongs to guests, and ONLY to guests.
    //
    // hasFreePreviewRun() reads a localStorage counter and nothing else, so a
    // signed-in user with fewer than three runs recorded in this browser was sent
    // down the guest path. The server's free-preview limiter then answered a paying
    // customer with 429 `guest/free-preview-used` — "You've used your free preview
    // for this feature. Please sign in to continue." — and because no optimization
    // ran, no credit was consumed either. Both halves of Sentry JAVASCRIPT-REACT-1H
    // (preview_mode: true on a signed-in session) come from this one missing check.
    if (isGuestMode && hasFreePreviewRun()) {
      void handleGenerateActual({ freePreview: true });
      return;
    }

    // Wait for credits to load before showing modal
    if (creditsLoading) {
      return;
    }
    setShowConfirmModal(true);
  };

  // Handler for confirmed optimization action
  const handleConfirmOptimize = async () => {
    setShowConfirmModal(false);
    await handleGenerateActual();
  };

  const handleClear = () => {
    if (onClear) {
      onClear();
    } else {
      setOptimizations([]);
    }
    // Also reset all optimization metrics to clear stale data (this includes the
    // verified potential, which lives in optimizationMetrics.verifiedPotential).
    resetOptimizationMetrics();
    setVerifyAnomaly(null);
    setSessionId(null);
  };

  const handleRefineBullet = useCallback(async (opt: OptimizationResult, instructionValue: string) => {
    const instruction = instructionValue.trim();
    if (!instruction) return;

    const resumeForGrounding = resumeText || (originalResume ? JSON.stringify(originalResume) : '');
    if (!resumeForGrounding) {
      setRefineError(t('sections.optimize.refine.noResume', 'Resume text is unavailable to ground the refinement.'));
      return;
    }

    setRefineLoadingId(opt.sectionId);
    setRefineError(null);
    try {
      const revision = getPrivateSessionRevision();
      const { refineBullet } = await import('@/services/api');
      if (getPrivateSessionRevision() !== revision || useResumeStore.getState().optimizations.find(card => card.sectionId === opt.sectionId) !== opt) return;
      const jobContext = typeof window !== 'undefined'
        ? getCompatibleStorageItem(LAST_JOB_KEY) || ''
        : '';

      const result = await refineBullet({
        original: Array.isArray(opt.original) ? opt.original.join('\n') : opt.original,
        currentImproved: Array.isArray(opt.optimized) ? opt.optimized.join('\n') : opt.optimized,
        userInstruction: instruction,
        jobContext,
        resumeText: resumeForGrounding,
        language: i18n.language,
      });

      if (useResumeStore.getState().optimizations.find(card => card.sectionId === opt.sectionId) !== opt) return;
      refineOptimization(opt.sectionId, { ...result, instruction }, opt);
      analytics.track('bullet_refined', { section_type: opt.sectionType });
      setRefiningCardId(null);
      setRefineInstruction('');
    } catch (err) {
      console.error('[RefineBullet] Refine failed:', err);
      setRefineError(err instanceof Error ? err.message : t('sections.optimize.refine.failed', 'Failed to refine bullet. Please try again.'));
    } finally {
      setRefineLoadingId(null);
    }
  }, [i18n.language, originalResume, refineOptimization, resumeText, t]);

  const toggleCard = useCallback((sectionId: string) => {
    setExpandedCards(prev => {
      const newSet = new Set(prev);
      if (newSet.has(sectionId)) {
        newSet.delete(sectionId);
      } else {
        newSet.add(sectionId);
      }
      return newSet;
    });
  }, []);

  const toggleScoreCategory = (category: keyof CategoryScoresData) => {
    setExpandedScoreCategories(prev => {
      const next = new Set(prev);
      if (next.has(category)) {
        next.delete(category);
      } else {
        next.add(category);
      }
      return next;
    });
  };

  const queueGroups = useMemo<QueueGroup[]>(() => {
    const workEntries = (originalResume?.work ?? []) as Work[];
    const groups = new Map<string, QueueGroup & { order: number }>();
    const orderByType: Record<string, number> = {
      headline: 0,
      summary: 1,
      experience: 2,
      skills: 1000,
      certifications: 1001,
      projects: 1002,
      education: 1003,
      general: 1004,
    };
    let unmatchedExperienceIndex = 0;

    const getText = (value: string | string[] | undefined) => Array.isArray(value) ? value.join('\n') : value ?? '';
    const findWorkIndex = (opt: OptimizationResult) => {
      const originalText = getText(opt.original).toLowerCase();
      if (!originalText) return -1;

      return workEntries.findIndex((work) => {
        const fields = [
          work.position,
          work.name,
          work.summary,
          ...(work.highlights ?? []),
        ].filter(Boolean);

        return fields.some((field) => {
          const normalized = field.toLowerCase();
          return normalized.includes(originalText) || originalText.includes(normalized);
        });
      });
    };

    const workTitle = (work: Work | undefined, fallbackIndex: number) => {
      if (!work) return t('sections.optimize.queue.experienceFallback', { defaultValue: 'Experience {{number}}', number: fallbackIndex + 1 });
      const dateRange = [work.startDate, work.endDate].filter(Boolean).join(' - ');
      const parts = [work.position, work.name, dateRange].filter(Boolean);
      return parts.length > 0
        ? parts.join(' · ')
        : t('sections.optimize.queue.experienceFallback', { defaultValue: 'Experience {{number}}', number: fallbackIndex + 1 });
    };

    optimizations.forEach((opt) => {
      const sectionType = opt.sectionType || 'general';
      const kind: QueueGroup['kind'] = getActionability(sectionType) === 'recommendation' ? 'recommendation' : 'actionable';
      let groupId = `section-${sectionType}`;
      let title = t(`sections.optimize.tabs.${sectionType}`, sectionType);
      let subtitle: string | undefined;
      let order = orderByType[sectionType] ?? orderByType.general;

      if (sectionType === 'experience') {
        const matchedIndex = findWorkIndex(opt);
        const fallbackIndex = matchedIndex >= 0 ? matchedIndex : unmatchedExperienceIndex++;
        const work = matchedIndex >= 0 ? workEntries[matchedIndex] : undefined;
        groupId = `work-${fallbackIndex}`;
        title = workTitle(work, fallbackIndex);
        subtitle = t('sections.optimize.queue.workSubtitle', 'Work experience');
        order = orderByType.experience + (fallbackIndex / 100);
      }

      if (sectionType === 'skills') {
        title = t('sections.optimize.queue.recommendedSkills', 'Recommended skills');
        subtitle = t('sections.optimize.queue.skillsHonesty', 'Add only skills you genuinely have.');
      }
      if (sectionType === 'certifications') {
        title = t('sections.optimize.queue.recommendedCertifications', 'Recommended certifications');
        subtitle = t('sections.optimize.queue.certificationsHonesty', 'Advice to consider — your existing certificates are never changed.');
      }

      if (!groups.has(groupId)) {
        groups.set(groupId, {
          id: groupId,
          title,
          subtitle,
          type: sectionType as QueueGroup['type'],
          kind,
          items: [],
          order,
        });
      }

      groups.get(groupId)?.items.push(opt);
    });

    return Array.from(groups.values())
      .sort((a, b) => a.order - b.order)
      .map(({ order: _order, ...group }) => group);
  }, [optimizations, originalResume?.work, t]);

  const filteredQueueGroups = useMemo(() => queueGroups.reduce<QueueGroup[]>((acc, group) => {
    // Pending/Applied are implementation-progress filters — recommendation-only
    // groups have no applied state, so they remain visible until the Applied filter.
    if (queueFilter === 'applied' && group.kind === 'recommendation') return acc;
    const items = group.items.filter((item) => {
      if (queueFilter === 'pending') return !item.applied;
      if (queueFilter === 'applied') return item.applied;
      return true;
    });
    if (items.length > 0) acc.push({ ...group, items });
    return acc;
  }, []), [queueFilter, queueGroups]);

  const visibleQueueOptimizations = useMemo(
    () => filteredQueueGroups.flatMap((group) => group.items),
    [filteredQueueGroups],
  );
  const hasOptimizationResults = optimizations.length > 0;
  const hasKeywordData = keywordBuckets.add.length + keywordBuckets.neutral.length + keywordBuckets.remove.length > 0;
  const queueFilters = [
    { id: 'all', label: t('sections.optimize.queue.filters.all', 'All') },
    { id: 'pending', label: t('sections.optimize.queue.filters.pending', 'Pending') },
    { id: 'applied', label: t('sections.optimize.queue.filters.applied', 'Applied') },
  ] as const;
  const categoryScores = optimizationMetrics.categoryScores as unknown as CategoryScoresData | undefined;
  const hiddenMatches = (optimizationMetrics.keywordStrategy?.hiddenMatches as HiddenMatch[] | undefined) || [];
  const mirroredPhrases = (optimizationMetrics.keywordStrategy?.mirroredPhrases as string[] | undefined) || [];
  const structuralChanges = (optimizationMetrics.keywordStrategy?.structuralChanges as string[] | undefined) || [];

  const handleApplyOptimization = useCallback((opt: OptimizationResult) => {
    analytics.trackOptimization('applied', { section_type: opt.sectionType });
    if (isGuestMode) {
      const jobDescription = getCompatibleStorageItem(LAST_JOB_KEY) || '';
      analytics.trackGuestSuggestionApplied({ attempt: getFreeOptimizeRunCount(), sectionType: opt.sectionType });
      if (jobDescription.trim()) setGuestValidationJobDescription(jobDescription);
    }
    applyOptimization(opt.sectionId);
  }, [applyOptimization, isGuestMode]);

  const handleApplyQueueGroup = useCallback((ids: string[]) => {
    if (isGuestMode && ids.length > 0) {
      const jobDescription = getCompatibleStorageItem(LAST_JOB_KEY) || '';
      const firstOptimization = optimizations.find((optimization) => optimization.sectionId === ids[0]);
      analytics.trackGuestSuggestionApplied({ attempt: getFreeOptimizeRunCount(), sectionType: firstOptimization?.sectionType || 'general' });
      if (jobDescription.trim()) setGuestValidationJobDescription(jobDescription);
    }
    ids.forEach((sectionId) => applyOptimization(sectionId));
  }, [applyOptimization, isGuestMode, optimizations]);

  const handleRevertQueueGroup = useCallback((ids: string[]) => {
    ids.forEach((sectionId) => revertOptimization(sectionId));
  }, [revertOptimization]);

  const handleApplyAll = useCallback(() => {
    analytics.trackOptimization('applied_all');
    applyAllOptimizations();
  }, [applyAllOptimizations]);

  const handleUnapplyAll = useCallback(() => {
    analytics.trackOptimization('reverted_all');
    revertAllOptimizations();
  }, [revertAllOptimizations]);

  const handleToggleCompare = useCallback((sectionId: string) => {
    setCompareMode((currentSectionId) => currentSectionId === sectionId ? null : sectionId);
  }, []);

  const handleStartRefine = useCallback((sectionId: string) => {
    setRefineError(null);
    setRefineInstruction('');
    setRefiningCardId((currentSectionId) => currentSectionId === sectionId ? null : sectionId);
  }, []);

  const handleContinue = () => {
    if (!showingEdits && presentation.counts.actionableApplied > 0) {
      useResumeStore.getState().setShowOptimized(true);
    }
    if (onContinueToExport) {
      onContinueToExport();
      return;
    }

    if (onExport) {
      void onExport('optimized');
    }
  };

  // State D CTA: focus the user on the existing Match gaps / Strategic Reality
  // Check. Uses the established cross-section navigation event (MainContent
  // listens for watheq:navigate-tab); MatchSection reads the anchor on arrival.
  const handleReviewMatchGaps = () => {
    try {
      sessionStorage.setItem('watheq:pendingMatchAnchor', 'gaps');
    } catch { /* storage unavailable — navigation alone still helps */ }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('watheq:navigate-tab', { detail: { tab: 'match' } }));
    }
  };

  // Only the applied projection or fully applied verified score is shareable.
  // Hypothetical unapplied potentials are never shared.
  const shareAfterScore = presentation.arrowTarget;
  const shareDelta = shareAfterScore !== null && presentation.baselineScore !== null
    ? shareAfterScore - presentation.baselineScore
    : 0;

  return (
    <div className="space-y-6">
      {(optimizeRun?.assessment || optimizeRun?.status === 'succeeded') && <CandidateEvidenceReport resumeText={refreshRecord ? assessmentText : resumeText ?? ''} jobDescription={jobDescription}
        language={isArabic ? 'ar' : 'en'} assessmentCurrent={Boolean(refreshRecord) || (assessmentCurrent && assessmentText === (resumeText ?? ''))} run={optimizeRun}
        refreshedAssessment={refreshRecord}
        sources={refreshRecord ? evidenceSources : evidenceData?.evidenceSources ?? []} cards={optimizations ?? []} omissions={refreshRecord ? undefined : omissions}
        onRefresh={() => void refreshAssessment()} refreshDisabled={refreshBusy || isBusy || !assessmentText.trim() || !jobDescription.trim() || creditsLoading}
        refreshBusy={refreshBusy} refreshFailed={refreshFailure === refreshKey}
        refreshCost={isGuestMode ? 0 : FEATURE_COSTS.ai_match} />}
      {omissions && (omissions.resumeCharacters !== 0 || omissions.clarificationCharacters !== 0) && (
        <p role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-950 dark:text-amber-100">
          {t('optimization.inputOmitted', { defaultValue: 'Some supplied input was omitted before analysis: {{resume}} resume characters and {{clarifications}} answer characters. The suggestions did not evaluate that omitted text.',
            resume: omissions.resumeCharacters,
            clarifications: omissions.clarificationCharacters,
          })}
        </p>
      )}
      {!assessmentCurrent && optimizations.length > 0 && (
        <p role="note" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-950 dark:text-amber-100">
          {isArabic
            ? 'هذه الاقتراحات من تقييم سابق ولا تعكس السيرة الذاتية والوظيفة الحاليتين. أعد التحليل للحصول على نتيجة حديثة.'
            : 'These suggestions are from a previous assessment and do not reflect the current resume and job. Analyze again for a current result.'}
        </p>
      )}
      {/* Header Section */}
      <GlassCard className="overflow-hidden relative">
        {/* Background Accents */}
        <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/5 rounded-full blur-3xl -mr-32 -mt-32 pointer-events-none" />
        <div className="absolute bottom-0 left-0 w-64 h-64 bg-gold-500/10 rounded-full blur-3xl -ml-32 -mb-32 pointer-events-none" />

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 relative z-10 mb-6">
          <div className="flex items-center gap-4 min-w-0">
            <div className="shrink-0 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 shadow-lg shadow-emerald-900/5">
              <Sparkles className="w-6 h-6 text-emerald-700 dark:text-emerald-300" />
            </div>
            <div className="min-w-0">
              <h3 className="text-xl font-bold text-gray-900 dark:text-white tracking-tight">
                {t('sections.optimize.title', 'Optimize Resume')}
              </h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                {t('sections.optimize.subtitle', 'AI-powered suggestions to improve your resume score')}
              </p>
            </div>
          </div>
          <div className="flex w-full md:w-auto flex-wrap items-center justify-start md:justify-end gap-3">
            {optimizations.length > 0 && (
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={handleClear}
                className="text-gray-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10"
                leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
              >
                {t('common.clear', 'Clear')}
              </GlassButton>
            )}
          </div>
        </div >

        {/* No Resume Warning */}
        {
          !hasResume && (
            <div className="flex items-center gap-3 p-4 bg-amber-500/10 border border-amber-500/20 rounded-xl mb-6 backdrop-blur-sm">
              <div className="p-2 bg-amber-500/10 rounded-lg">
                <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              </div>
              <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
                {t('sections.optimize.uploadFirst', 'Please upload a resume first')}
              </p>
            </div>
          )
        }

        {/* Optimize Button */}
        {!hasOptimizationResults && (
          <>
          <GlassButton type="button" variant="primary" size="lg" onClick={handleGenerate} disabled={isBusy || !hasResume} isLoading={isBusy} aria-busy={isBusy || undefined} className="w-full">
              {isOptimizing ? (
                <>
                  <span className="font-semibold">
                    {t('sections.optimize.optimizingResume', 'Optimizing Resume...')}
                  </span>
                </>
              ) : isCheckingQuestions ? (
                <>
                  <span className="font-semibold">
                    {t('sections.optimize.checkingQuestions', 'Checking if a few quick questions can improve your result…')}
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="h-5 w-5" />
                  <span className="font-semibold">
                    {hasResume
                      ? (
                        <>
                          {t('sections.optimize.optimizeBtn', 'Optimize Resume with AI')}
                          {/* A signed-in user always pays now, so the price is always
                              shown to them. Hiding it whenever a localStorage counter
                              was under three told paying users the run was free. */}
                          {(!isGuestMode || !hasFreePreviewRun()) && (
                            <span className="ml-2 text-xs opacity-75">({formatCredits(FEATURE_COSTS.optimize, i18n.language)} {t('common.credits', 'credits')})</span>
                          )}
                        </>
                      )
                      : t('sections.optimize.runMatchFirst', 'Upload Resume First')
                    }
                  </span>
                </>
              )}
          </GlassButton>
          {isCheckingQuestions && (
            <p role="status" className="mt-3 text-xs text-center text-gray-500 dark:text-gray-400">
              {t('sections.optimize.checkingQuestionsDescription', 'If useful, we’ll ask up to 3 short questions before optimizing.')}
            </p>
          )}
          </>
        )}
        {hasResume && !hasOptimizationResults && (
          <p className="mt-3 text-xs text-center text-gray-500 dark:text-gray-400">
            {t('trust.askBeforeRewrite', 'When proof may be missing, Watheq can ask clarifying questions before rewriting.')}
            {' '}
            {t('trust.reviewBeforeExport', 'Review every suggestion before export.')}
          </p>
        )}
      </GlassCard >

      {/* Save or reopen this optimization run for a specific job. */}
      <JobVariantsBar />

      {optimizations.length > 0 && (
        <ScoreHeader
          presentation={presentation}
          isAutoVerifying={isAutoVerifying}
          verifyAnomaly={verifyAnomaly}
          verifyRetryUsed={verifyRetryUsed}
          appliedVerifyStatus={appliedVerifyStatus}
          onRequestAppliedVerify={requestAppliedVerification}
          categoryScores={categoryScores}
          expanded={scoreHeaderExpanded}
          expandedCategories={expandedScoreCategories}
          isArabic={isArabic}
          isOptimizing={isOptimizing}
          canExport={canExport}
          onToggleExpanded={() => setScoreHeaderExpanded((value) => !value)}
          onToggleCategory={toggleScoreCategory}
          onRetryVerify={retryVerifyOptimizedResume}
          onVerify={assessmentCurrent && jobDescription.trim() && originalResume ? () =>
            void verifyOptimizedResume(jobDescription, resultsSummaryData.beforeScore, { freePreview: isGuestMode })
            : undefined}
          verifyCost={isGuestMode ? 0 : FEATURE_COSTS.ai_match}
          onRerun={handleGenerate}
          onContinue={handleContinue}
          onReviewMatchGaps={handleReviewMatchGaps}
        />
      )}

      {optimizations.length > 0 && (
        <CharacterResultsCompanion
          variant="optimize"
          baselineScore={presentation.isPlaceholderScore ? null : presentation.baselineScore}
          projectedScore={presentation.currentAppliedProjection}
          targetScore={presentation.verifiedAllSuggestionsScore ?? presentation.allSuggestionsPotentialEstimate}
          targetKind={presentation.verifiedAllSuggestionsScore !== null
            ? 'verified'
            : presentation.allSuggestionsPotentialEstimate !== null ? 'estimate' : null}
          suppressCelebration={presentation.verifiedOutcome === 'decreased'}
        />
      )}

      {optimizations.length > 0 && (
        <ScoreDiffBreakdown
          presentation={presentation}
          improvement={optimizationMetrics.improvement ?? null}
          optimizations={optimizations}
        />
      )}

      {optimizations.length > 0 && shareDelta > 10 && shareAfterScore !== null && (
        <div className="flex justify-end">
          <GlassButton
            variant="secondary"
            size="sm"
            onClick={() => {
              analytics.track('share_card_opened', {
                before_score: resultsSummaryData.beforeScore,
                after_score: shareAfterScore,
                improvement: shareDelta,
              });
              setShowShareCard(true);
            }}
            leftIcon={<Share2 className="w-3.5 h-3.5" />}
          >
            {t('sections.optimize.shareResult', 'Share Your Result')}
          </GlassButton>
        </div>
      )}

      {/* Share Score Card Modal */}
      {showShareCard && shareAfterScore !== null && (
        <Suspense fallback={null}>
          <ShareScoreCard
            beforeScore={resultsSummaryData.beforeScore}
            afterScore={shareAfterScore}
            onClose={() => setShowShareCard(false)}
          />
        </Suspense>
      )}

      {optimizations.length > 0 && (
        <StrategyBlock
          expanded={strategyExpanded}
          hasKeywordData={hasKeywordData}
          keywordBuckets={keywordBuckets}
          gapAnalysis={Array.isArray(optimizationMetrics.gapAnalysis) ? optimizationMetrics.gapAnalysis as GapItem[] : null}
          hiddenMatches={hiddenMatches}
          mirroredPhrases={mirroredPhrases}
          structuralChanges={structuralChanges}
          isArabic={isArabic}
          onToggle={() => setStrategyExpanded((value) => !value)}
        />
      )}

      {/* Pipeline attachment and mark-applied CTAs */}
      {activeJobApplicationId && pendingAttachment && (
        <GlassCard padding="md" className="mb-2">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-emerald-500/10">
              <Briefcase className="w-5 h-5 text-emerald-700 dark:text-emerald-300" />
            </div>
            <div className="flex-1">
              <p className="text-sm font-medium text-gray-900 dark:text-white">
                {t('pipeline.attachExport', 'Attach this resume to saved job?')}
              </p>
              <p className="text-xs text-gray-500">{pendingAttachment.fileName}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              <GlassButton variant="secondary" size="sm" onClick={onAttachExport}>
                {t('pipeline.attachExportBtn', 'Attach Resume')}
              </GlassButton>
              <GlassButton variant="ghost" size="sm" onClick={onMarkApplied}>
                {t('pipeline.markAsApplied', 'Mark as Applied')}
              </GlassButton>
            </div>
          </div>
        </GlassCard>
      )}

      {activeJobApplicationId && hasExportedForActiveJob && !pendingAttachment && (
        <GlassCard padding="md" className="mb-2">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-emerald-500/10">
              <CheckCircle2 className="w-5 h-5 text-emerald-500" />
            </div>
            <div className="flex-1">
              <p className="text-sm font-medium text-gray-900 dark:text-white">
                {t('pipeline.markAppliedQuestion', 'Did you apply with this version?')}
              </p>
            </div>
            <GlassButton variant="secondary" size="sm" onClick={onMarkApplied}>
              {t('pipeline.markAsApplied', 'Mark as Applied')}
            </GlassButton>
          </div>
        </GlassCard>
      )}

      {/* ATS Explainability — why this score, mapped to real resume/JD text */}
      {optimizations.length > 0 && (
        <AtsExplainabilityPanel
          source={optimizeExplainabilitySource}
          context="optimize"
          className="mb-2"
        />
      )}
      {/* Optimization Cards Section */}
      <div className="relative space-y-4">
        {hasOptimizationResults && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 overflow-x-auto rounded-xl border border-[color:var(--glass-border)] bg-[color:var(--surface-control)] p-1 dark:border-white/10 dark:bg-black/20">
              {queueFilters.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => setQueueFilter(filter.id)}
                  className={cn(
                    'min-h-11 rounded-lg px-4 text-sm font-medium transition-colors whitespace-nowrap',
                    queueFilter === filter.id
                      ? 'bg-[color:var(--surface-glass-elevated)] text-gray-900 shadow-sm dark:bg-white/10 dark:text-white'
                      : 'text-gray-500 hover:bg-[color:var(--surface-control-hover)] hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-white'
                  )}
                >
                  {filter.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <div className="flex items-center rounded-xl border border-[color:var(--glass-border)] bg-[color:var(--surface-control)] p-1 dark:border-white/10 dark:bg-black/20">
                <button
                  type="button"
                  onClick={() => setViewMode('split')}
                  aria-pressed={viewMode === 'split'}
                  className={cn(
                    'min-h-9 rounded-lg px-3 text-xs font-medium transition-colors',
                    viewMode === 'split'
                      ? 'bg-[color:var(--surface-glass-elevated)] text-gray-900 shadow-sm dark:bg-white/10 dark:text-white'
                      : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                  )}
                >
                  {t('sections.optimize.sideBySide', 'Split')}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('diff')}
                  aria-pressed={viewMode === 'diff'}
                  className={cn(
                    'min-h-9 rounded-lg px-3 text-xs font-medium transition-colors',
                    viewMode === 'diff'
                      ? 'bg-[color:var(--surface-glass-elevated)] text-gray-900 shadow-sm dark:bg-white/10 dark:text-white'
                      : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                  )}
                >
                  {t('sections.optimize.inlineDiff', 'Diff')}
                </button>
              </div>
              {presentation.counts.actionableTotal > presentation.counts.actionableApplied && (
                <GlassButton
                  variant="primary"
                  size="sm"
                  onClick={handleApplyAll}
                  leftIcon={<CheckCheck className="w-3.5 h-3.5" />}
                >
                  {t('sections.optimize.queue.applyAllRemaining', {
                    defaultValue: 'Apply All ({{count}} remaining)',
                    count: presentation.counts.actionableTotal - presentation.counts.actionableApplied,
                  })}
                </GlassButton>
              )}
              {presentation.counts.actionableApplied > 0 && (
                <GlassButton
                  variant="ghost"
                  size="sm"
                  onClick={handleUnapplyAll}
                  leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                  className="hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400"
                >
                  {t('sections.optimize.results.unapplyAll', {
                    defaultValue: 'Unapply All ({{count}} applied)',
                    count: presentation.counts.actionableApplied,
                  })}
                </GlassButton>
              )}
              {visibleQueueOptimizations.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const visibleIds = visibleQueueOptimizations.map(o => o.sectionId);
                    const allExpanded = visibleIds.every(id => expandedCards.has(id));
                    setExpandedCards(prev => {
                      const next = new Set(prev);
                      visibleIds.forEach(id => {
                        if (allExpanded) {
                          next.delete(id);
                        } else {
                          next.add(id);
                        }
                      });
                      return next;
                    });
                  }}
                  className="min-h-11 rounded-lg border border-[color:var(--glass-border)] bg-[color:var(--surface-control)] px-3 text-xs font-medium text-gray-500 transition-colors hover:bg-[color:var(--surface-control-hover)] hover:text-gray-900 dark:border-white/10 dark:bg-white/5 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-white"
                >
                  {visibleQueueOptimizations.every(o => expandedCards.has(o.sectionId))
                    ? t('sections.optimize.collapseAll', 'Collapse All')
                    : t('sections.optimize.expandAll', 'Expand All')
                  }
                </button>
              )}
            </div>
          </div>
        )}

        {filteredQueueGroups.length > 0 ? (
          <div className="grid gap-4">
            {filteredQueueGroups.map((group) => {
              const isRefiningHere = group.items.some((item) => item.sectionId === refiningCardId);

              return (
                <JobGroupCard
                  key={`${variantRestoreNonce}:${group.id}`}
                  group={group}
                  evidenceSources={evidenceSources}
                  viewMode={viewMode}
                  expandedCards={expandedCards}
                  compareMode={compareMode}
                  refiningCardId={isRefiningHere ? refiningCardId : null}
                  refineInstruction={isRefiningHere ? refineInstruction : ''}
                  refineLoadingId={isRefiningHere ? refineLoadingId : null}
                  refineError={isRefiningHere ? refineError : null}
                  refinableSections={REFINABLE_SECTIONS}
                  isArabic={isArabic}
                  onToggleCard={toggleCard}
                  onToggleCompare={handleToggleCompare}
                  onApply={handleApplyOptimization}
                  onRevert={revertOptimization}
                  onConfirm={confirmOptimization}
                  onEdit={editOptimization}
                  onApplyGroup={handleApplyQueueGroup}
                  onRevertGroup={handleRevertQueueGroup}
                  onCopy={onCopy}
                  onStartRefine={handleStartRefine}
                  onRefineInstructionChange={setRefineInstruction}
                  onSubmitRefine={handleRefineBullet}
                />
              );
            })}
          </div>
        ) : hasOptimizationResults ? (
          <GlassCard padding="sm" className="border-dashed border-[color:var(--glass-border-strong)] dark:border-white/10">
            <div className="flex flex-col items-center gap-3 py-4 text-center">
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t('sections.optimize.queue.emptyFiltered')}
              </p>
              <GlassButton variant="secondary" size="sm" onClick={() => setQueueFilter('all')}>
                {t('sections.optimize.queue.filters.all', 'All')}
              </GlassButton>
            </div>
          </GlassCard>
        ) : (
          <GlassCard padding="lg" className="border-dashed border-[color:var(--glass-border-strong)] dark:border-white/10">
            <div className="text-center text-gray-500 py-8">
              <div className="w-16 h-16 rounded-full bg-[color:var(--surface-control)] dark:bg-white/5 flex items-center justify-center mx-auto mb-4">
                <Sparkles className="w-8 h-8 text-gray-600" />
              </div>
              <h4 className="text-lg font-medium text-gray-600 dark:text-gray-400 mb-2">
                {t('sections.optimize.emptyTitle', 'Ready to Optimize?')}
              </h4>
              <p className="max-w-md mx-auto text-sm opacity-60">
                {t('sections.optimize.emptyState', 'Run an analysis to generate AI-powered optimization cards for your resume.')}
              </p>
            </div>
          </GlassCard>
        )}
        {isGuestMode && guestValidationJobDescription && (
          <GuestValidationPrompt
            key={guestValidationJobDescription}
            jobDescription={guestValidationJobDescription}
            attempt={Math.max(1, getFreeOptimizeRunCount())}
            onClose={() => setGuestValidationJobDescription(null)}
          />
        )}
      </div>

      {/* Rate Limit Banner */}
      {
        isRateLimited && (
          <RateLimitBanner
            retryAfter={retryAfter}
            onRetry={() => {
              clearRateLimit();
              handleGenerate();
            }}
            onDismiss={clearRateLimit}
          />
        )
      }

      {/* Optimization Loading Toast - Non-blocking */}
      {
        isOptimizing && createPortal(
          <div className="fixed inset-x-3 bottom-4 sm:inset-x-auto sm:right-6 sm:bottom-6 z-[100] animate-in slide-in-from-bottom-4 fade-in duration-200 ease-out pointer-events-auto">
            <LoadingMessages type="optimize" estimatedTime={25000} className="max-w-full sm:max-w-sm" />
          </div>,
          document.body
        )
      }

      {/* Credit Confirmation Modal */}
      <ConfirmActionModal
        isOpen={showConfirmModal}
        onClose={() => setShowConfirmModal(false)}
        onConfirm={handleConfirmOptimize}
        feature="optimize"
        isLoading={isOptimizing}
      />
      <ConfirmActionModal
        isOpen={showAppliedVerifyConfirm}
        onClose={() => setShowAppliedVerifyConfirm(false)}
        onConfirm={confirmAppliedVerification}
        feature="ai_match"
        isLoading={appliedVerifyState === 'pending'}
        isFree={appliedVerifyIsFree}
      />
    </div >
  );
}

export default OptimizeSection;
