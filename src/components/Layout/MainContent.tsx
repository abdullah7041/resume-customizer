import { privateStorage } from '@/lib/auth/privateSession';
import { getPrivateSessionRevision } from "@/lib/auth/privateSession";
import { lazy, Suspense, Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, FileText, Sparkles, Target, MessageSquare, Mail, LayoutTemplate, Trash2, AlertTriangle, Briefcase, Building2, Lock, LogIn, MoreHorizontal, ShieldCheck } from "lucide-react";
import {
  parseResume,
  analyzeResumeWithAI,
  analyzeResumeTruthCheck,
  optimizeResume,
  optimizeResumeStream,
  generateClarifications,
  extractJobMetadata,
  isAuthRequiredError,
  AI_DEFAULT_TEMPERATURE,
} from "../../services/api.js";
import { ClarificationModal, type ClarificationQuestion } from "@/components/modals/ClarificationModal";
import {
  filterClarificationQuestionsByHardStops,
  appendClarificationHistory,
  formatClarificationHistory,
  formatClarificationAnswers,
  loadPersistentHardStops,
  isRepeatedClarificationQuestion,
  persistHardStops,
  shouldRequestClarifications,
  type ClarificationAnswers,
  type ClarificationHistoryEntry,
  type WorkEntry,
} from "@/lib/clarifications";
import { useAuth } from "../../hooks/useAuth";
import UploadSection from "../sections/UploadSection";
import { isIntentPrompted, markIntentPrompted } from "../../lib/onboarding/intentPromptFlag";
import { isOnboarded } from "../../lib/onboarding/onboardedFlag";
import { fingerprintResume, findSavedResume, useResumeLibraryStore } from "@/lib/resumeLibrary";
import { ResumeSelector } from "@/components/ui/ResumeSelector";
// KeywordsSection removed from MVP navigation - functionality merged into Optimize section

// Lazy-loaded tab sections — each gets its own chunk
const MatchSection = lazy(() => import("../sections/MatchSection").then(m => ({ default: m.MatchSection })));
const TruthCheckSection = lazy(() => import("../sections/TruthCheckSection").then(m => ({ default: m.TruthCheckSection })));
const OptimizeSection = lazy(() => import("../sections/OptimizeSection").then(m => ({ default: m.OptimizeSection })));
const InterviewSection = lazy(() => import("../sections/InterviewSection").then(m => ({ default: m.InterviewSection })));
const BulkAnalysisSection = lazy(() => import("../sections/BulkAnalysisSection").then(m => ({ default: m.BulkAnalysisSection })));
const CoverLetterSection = lazy(() => import("../sections/CoverLetterSection").then(m => ({ default: m.CoverLetterSection })));
const Vision2030Section = lazy(() => import("../Vision2030/Vision2030Section").then(m => ({ default: m.Vision2030Section })));
const LandingPage = lazy(() => import("../../pages/LandingPage"));
const PipelineSection = lazy(() => import("../sections/PipelineSection").then(m => ({ default: m.PipelineSection })));
const JobFeedSection = lazy(() => import("@/components/sections/JobsFirstSection"));
const TemplateGallery = lazy(() => import("../sections/TemplatesSection"));
const OnboardingChat = lazy(() => import("../onboarding/OnboardingChat"));

import type { Tab } from "../ui/GlassTabs";
import { MobileWorkflowNav, type MobileWorkflowItem } from "../ui/MobileWorkflowNav";
import { WorkflowStepper, type WorkflowStep, type WorkflowStepStatus } from "../ui/WorkflowStepper";
import Toast, { ToastContainer } from "../ui/Toast";
import { GlassButton } from "../ui/GlassButton";
import { SignInDialog } from "@/components/ui/SignInDialog";
import { GlassCard } from "../ui/GlassCard";
import { ParallaxContainer } from "../ui/ParallaxSection";
import { attachExportToJobApplication, createJobApplication, updateJobApplication } from "@/services/pipeline";
import { shouldAutoSaveJob } from "@/lib/utils/pipelineAutoSave";
import { resetAnalyticsFlow, startFunnelAttempt } from '@/services/productAnalytics';
import { analytics } from "../../services/analytics";
import type { ExtractedJobCriteria, ExtractedJobMetadata, JobApplication } from "@/types/pipeline";
import type { ResumeTruthCheckResult } from "../../types/truth-check";
import { createAssessmentContext, canAcceptAssessment } from "@/lib/match/assessmentContext";
import type { AssessmentContext, AssessmentInput, AssessmentRecord } from "@/types/assessment";
import type { MatchResult } from "@/types/analysis";
import type { OptimizationResult } from "@/types/templates";
import { clearStoredMatchAnalysis, loadStoredMatchAssessment, saveMatchAssessment } from "@/lib/utils/matchAnalysisCache";
import ViewTextModal from "../ui/ViewTextModal";
import { ParsingWarningsBanner } from "../ui/ParsingWarningsBanner";
// Vision2030Summary removed - users should use the dedicated Vision 2030 tab instead
import { useResumeStore } from "../../lib/stores/resumeStore";
import { createExportSnapshot, reviewExport } from '@/lib/optimize/exportPreflight';
import { formatResumeToText } from '@/lib/utils/resumeUtils';
import type { ResumeSchema } from '@/types/resume';
import { emitHRSuperSaudEvent } from "@/features/hr-super-saud/events";
import { useHRSuperSaud } from "@/features/hr-super-saud/HRSuperSaudProvider";
import { useUserCredits } from "../../hooks/useUserCredits";
import { reportUserOutcome } from "@/lib/utils/userOutcome";
import { useFeatureFlags } from "@/hooks/useFeatureFlag";
import { useExitPresence } from "@/hooks/useExitPresence";
import { cn } from "@/lib/utils/cn";
import type { FeatureFlagName } from "@/types/featureFlags";
import type { OptimizeRunRecord } from "@/types/templates";

/** Lightweight skeleton shown while lazy sections load */
function SectionSkeleton() {
  return (
    <div className="space-y-4 animate-pulse">
      <div className="h-8 w-48 rounded-lg bg-gray-200 dark:bg-white/10" />
      <div className="h-64 w-full rounded-xl bg-gray-100 dark:bg-white/5" />
    </div>
  );
}

/** Error boundary that catches failed dynamic imports and shows a recovery UI */
class LazyErrorBoundary extends Component<
  { children: ReactNode; label?: string },
  { hasError: boolean }
> {
  constructor(props: { children: ReactNode; label?: string }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center gap-4 p-10 text-center">
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Failed to load {this.props.label ?? 'this section'}. This can happen after a hot-reload.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 rounded-lg bg-primary-500 text-white text-sm font-semibold hover:bg-primary-600 transition-colors"
          >
            Reload page
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}


const getTabsConfig = (t): (Tab & { icon: NonNullable<Tab["icon"]>; flag?: FeatureFlagName })[] => [
  { value: "resume", label: t("tabs.resume"), icon: FileText },
  { value: "truth-check", label: t("tabs.truthCheck", "Truth Check"), icon: ShieldCheck, flag: "truthCheck" },
  { value: "match", label: t("tabs.match"), icon: Target, flag: "aiMatch" },
  { value: "optimize", label: t("tabs.optimize"), icon: Sparkles, flag: "optimize" },

  { value: "templates", label: t("tabs.templates"), icon: LayoutTemplate, flag: "templatesExport" },
  { value: "more-tools", label: t("tabs.moreTools", "More tools"), icon: MoreHorizontal },
  { value: "interview", label: t("tabs.interview"), icon: MessageSquare, flag: "interview" },
  { value: "bulk", label: t("tabs.bulk"), icon: FileText, flag: "bulkAnalysis" },
  { value: "cover-letter", label: t("tabs.coverLetter"), icon: Mail, flag: "coverLetter" },
  { value: "vision2030", label: t("tabs.vision2030", "Vision 2030"), icon: Target, isPremium: true, flag: "vision2030" },
  { value: "job-feed", label: t("tabs.jobFeed", "Job Feed"), icon: Building2, flag: "jobFeed" },
  { value: "pipeline", label: t("tabs.pipeline", "Pipeline"), icon: Briefcase, flag: "pipeline" },
];
const PRIMARY_TAB_VALUES = ["resume", "truth-check", "match", "optimize", "templates", "more-tools"];
const PRE_UPLOAD_TAB_VALUES = new Set(PRIMARY_TAB_VALUES);
const MOBILE_PRIMARY_TAB_VALUES = PRIMARY_TAB_VALUES;
const MOBILE_SECONDARY_TAB_VALUES = ["interview", "bulk", "cover-letter", "vision2030", "job-feed", "pipeline"];
const SECONDARY_TAB_VALUES = new Set(MOBILE_SECONDARY_TAB_VALUES);

/**
 * Tools that work before a resume exists, and are therefore exempt from the
 * redirect below.
 *
 * The Job Feed ranks postings against a target role and never reads a CV except
 * for two optional suggestion chips; Pipeline tracks jobs saved before anything
 * was uploaded. Both were unreachable pre-upload for no reason of their own —
 * a blanket redirect sent every non-resume tab back to Upload, which silently
 * overrode the deliberate decision recorded on `mobileSecondarySteps` below.
 *
 * An allow-list rather than a `requiresResume` flag on each tab: forgetting to
 * add a tab here leaves it gated and visibly locked, which is loud. Forgetting
 * to set a per-tab flag would leave it looking reachable and snapping back,
 * which is the exact silent failure this replaces.
 *
 * Anything added here MUST render something useful with no `originalResume`.
 */
const RESUME_OPTIONAL_TAB_VALUES = new Set(["job-feed", "pipeline"]);

/** Those tools live behind this button, so it has to open without a resume too. */
const MORE_TOOLS_TAB_VALUE = "more-tools";

function isReachableWithoutResume(tabValue: string): boolean {
  return (
    tabValue === "resume" ||
    tabValue === MORE_TOOLS_TAB_VALUE ||
    RESUME_OPTIONAL_TAB_VALUES.has(tabValue)
  );
}

const containerClass = "app-shell w-full";

const TOAST_IDS = {
  upload: "toast:upload",
  truthCheck: "toast:truth-check",
  match: "toast:match",
  optimize: "toast:optimize",
};
/**
 * Identifies THIS page load, so an in-flight run is never mistaken for a dead one.
 *
 * Reporting every 'running' record at mount was wrong: a remount while a run was
 * genuinely in flight (a route change and back, React Strict Mode) would declare a
 * live run failed and stamp the record as such. A leftover record only proves an
 * interruption when the page that started it is gone.
 */
const PAGE_SESSION_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);

/**
 * How many toasts may be on screen at once.
 *
 * pushToast used to do setToasts([toast]) — it REPLACED the array, so exactly one
 * toast could exist and two concurrent features silently overwrote each other's
 * progress and results. Capped rather than unbounded so a burst cannot bury the
 * page; the oldest drops out first.
 */
const MAX_VISIBLE_TOASTS = 3;

const TAB_STORAGE_KEY = "watheq:lastActiveTab";
const RESUME_STORAGE_KEY = "watheq:resumeData";
const JOB_STORAGE_KEY = "watheq:lastJobDescription";
const MATCH_RUBRIC_VERSION = 'match-v1';
const OPTIMIZE_RUBRIC_VERSION = 'optimize-v1';
type MatchRequest = { id: string; input: AssessmentInput; context?: AssessmentContext; failed?: boolean };
type OptimizeRequest = {
  id: string;
  input: AssessmentInput;
  context?: AssessmentContext;
  inFlight: boolean;
  finishAnalytics: ReturnType<typeof startFunnelAttempt>;
};

const sameMatchInput = (left: AssessmentInput | undefined, right: AssessmentInput): boolean => {
  if (!left) return false;
  return left.resumeText === right.resumeText &&
    left.jobDescription === right.jobDescription &&
    left.language === right.language &&
    left.kind === right.kind &&
    left.isOptimized === right.isOptimized &&
    left.rubricVersion === right.rubricVersion;
};
const GUEST_MODE_STORAGE_KEY = "watheq:guestMode";
const GUEST_MODE_CHANGED_EVENT = "watheq:guestModeChanged";
const TRUTH_CHECK_STORAGE_KEY = "watheq:resumeTruthCheck";
const TRUTH_CHECK_CONTRACT_VERSION = 1;

type PendingOptimizeContinuation = {
  resolve: (result: unknown) => void;
};

const getId = () => {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
};

const scheduleTimeout = (callback, delay) => {
  const host = typeof window !== "undefined" ? window : globalThis;
  return host.setTimeout(callback, delay);
};

const getResumeFingerprint = (text: string) => {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return `${text.length}:${(first >>> 0).toString(36)}:${(second >>> 0).toString(36)}`;
};
const currentLibraryResumeKey = () => {
  const state = useResumeLibraryStore.getState();
  const active = state.entries.find(entry => entry.id === state.activeResumeId);
  return active ? `${active.id}:${active.fingerprint}` : null;
};
const getTruthCheckLanguage = (language?: string) => language?.toLowerCase().startsWith('ar') ? 'ar' : 'en';
const getHardStopsFingerprint = (hardStops: string[]) => hardStops
  .flatMap(value => {
    const normalized = value.trim().toLocaleLowerCase();
    return normalized ? [normalized] : [];
  })
  .sort()
  .join('|');

const loadCachedTruthCheck = (
  resumeText: string,
  hardStops: string[] = [],
  language?: string,
  allowUnscoped = false,
): ResumeTruthCheckResult | null => {
  if (typeof window === "undefined" || !resumeText) return null;
  try {
    const stored = privateStorage.getItem(TRUTH_CHECK_STORAGE_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored) as {
      contractVersion?: number;
      resumeHash?: string;
      hardStopsHash?: string;
      language?: string;
      resumeId?: string;
      resumeFingerprint?: string;
      result?: ResumeTruthCheckResult;
    };
    const library = useResumeLibraryStore.getState();
    const active = library.entries.find(entry => entry.id === library.activeResumeId);
    if (!active && !allowUnscoped) return null;
    return parsed?.contractVersion === TRUTH_CHECK_CONTRACT_VERSION
      && parsed?.resumeHash === getResumeFingerprint(resumeText)
      && (!active || (parsed.resumeId === active.id && parsed.resumeFingerprint === active.fingerprint))
      && (parsed.hardStopsHash ?? '') === getHardStopsFingerprint(hardStops)
      && parsed.language === getTruthCheckLanguage(language)
      && parsed.result
      ? parsed.result
      : null;
  } catch (error) {
    console.warn("[MainContent] Failed to load cached Truth Check:", error);
    privateStorage.removeItem(TRUTH_CHECK_STORAGE_KEY);
    return null;
  }
};

const getGuestPreviewLimitTelemetry = (error: unknown) => {
  const candidate = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const status = typeof candidate.status === "number" ? candidate.status : null;
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const message = error instanceof Error ? error.message.toLowerCase() : "";

  if (code === "file/guest-too-large") {
    return { source: "client_file_size" as const, status };
  }

  if (code === "guest/file-too-large") {
    return { source: "server_file_size" as const, status };
  }

  if (code === "guest/text-too-large") {
    return { source: "server_text_length" as const, status };
  }

  if (code === "guest/preview-unavailable") {
    return { source: "preview_unavailable" as const, status };
  }

  if (status === 429) {
    return {
      source: "server_rate_limit" as const,
      status,
      retryAfter: typeof candidate.retryAfter === "number" ? candidate.retryAfter : null,
    };
  }

  if (status === 503) {
    return { source: "preview_unavailable" as const, status };
  }

  if (status === 413) {
    return {
      source: message.includes("text") || message.includes("20,000")
        ? "server_text_length" as const
        : "server_file_size" as const,
      status,
    };
  }

  if (candidate.quotaExceeded === true) {
    return {
      source: "unknown" as const,
      status,
      limit: typeof candidate.limit === "number" ? candidate.limit : null,
      used: typeof candidate.used === "number" ? candidate.used : null,
      remaining: typeof candidate.remaining === "number" ? candidate.remaining : null,
    };
  }

  return null;
};

type AiDebugSnapshot = {
  status: "success" | "error";
  requestId?: string | null;
  model?: string | null;
  temperature?: number;
  tokens?: number | null;
  maxOutputTokens?: number | null;
  latencyMs?: number | null;
  statusCode?: number | null;
  errorCode?: string | null;
  errorDetail?: string | null;
};

type ClarificationOutcome = 'answered' | 'skipped';

const toRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? value as Record<string, unknown> : {};

const toNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const toStringValue = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value : null;

const getOptimizationScorePair = (result: unknown): { beforeScore: number; afterScore: number } | null => {
  const matchScoring = toRecord(toRecord(result).matchScoring);
  const beforeScore = toNumber(matchScoring.beforeScore);
  const explicitAfterScore = toNumber(matchScoring.afterScore);
  const improvement = toNumber(matchScoring.estimatedImprovement) ?? toNumber(matchScoring.improvement);
  const afterScore = explicitAfterScore ?? (beforeScore !== null && improvement !== null
    ? beforeScore + improvement
    : null);
  return beforeScore !== null && afterScore !== null ? { beforeScore, afterScore } : null;
};

const buildAiDebugSnapshot = (
  source: unknown,
  status: AiDebugSnapshot["status"]
): AiDebugSnapshot => {
  const record = toRecord(source);
  const debug = toRecord(record.debug);

  return {
    status,
    requestId: toStringValue(debug.requestId) ?? toStringValue(record.requestId),
    model: toStringValue(debug.model) ?? toStringValue(record.model),
    temperature: AI_DEFAULT_TEMPERATURE,
    tokens: toNumber(debug.tokens ?? record.tokens),
    maxOutputTokens: toNumber(debug.maxOutputTokens ?? record.maxOutputTokens),
    latencyMs: toNumber(debug.latencyMs ?? record.latencyMs),
    statusCode: status === "success"
      ? toNumber(record.statusCode) ?? 200
      : toNumber(record.statusCode ?? record.status),
    errorCode: status === "error"
      ? toStringValue(record.errorCode ?? record.code ?? record.type)
      : null,
    errorDetail: status === "error"
      ? toStringValue(record.errorDetail ?? record.message)
      : null,
  };
};

export default function MainContent() {
  const { t, i18n } = useTranslation();
  const { user, loading } = useAuth();
  const sessionRevision = useRef(getPrivateSessionRevision()).current;
  const [hasPendingResumeInput, setHasPendingResumeInput] = useState(false);
  const { refetch: refetchCredits, applyCreditsRemaining } = useUserCredits();
  const [guestMode, setGuestMode] = useState(() => {
    if (typeof window === "undefined") return false;
    return privateStorage.getItem(GUEST_MODE_STORAGE_KEY) === "true";
  });
  const isGuestMode = !user && guestMode;
  const isPremium = Boolean(
    user?.user_metadata?.is_premium ||
    user?.user_metadata?.tier === "premium" ||
    user?.app_metadata?.plan === "premium"
  );

  const [activeTab, setActiveTab] = useState(() => new URLSearchParams(window.location.search).get("tab") === "job-feed" ? "job-feed" : "resume");
  const [exportReviewSectionIds, setExportReviewSectionIds] = useState<string[]>([]);
  const [legacyExportConfirmation, setLegacyExportConfirmation] = useState<{ documentFingerprint: string; confirmedAt: string }>();
  const [pendingLegacyExport, setPendingLegacyExport] = useState<{ variant: string; exportMethod: string; documentFingerprint: string; documentText: string } | null>(null);
  const [flowProgress, setFlowProgress] = useState(0);
  // Path-A intent capture: after a successful parse, auto-show the inline role/comp/
  // location prompt. The mount gate must NOT depend on searchIntent being empty —
  // OnboardingChat writes searchIntent at the very first (role) slot, so gating on
  // emptiness would unmount the panel mid-flow before comp/location. Gate on
  // resume-parsed AND !intentPrompted; the child owns slot progression and the parent
  // only unmounts when it fires onComplete/onDismiss (which sets intentPrompted).
  // Seed intentPrompted true when an intent already exists so returning users with a
  // saved intent are not re-prompted — read once at mount, never reactively.
  const hasParsedResume = useResumeStore((state) => Boolean(state.originalResume));
  const variantRestoreNonce = useResumeStore((s) => s.variantRestoreNonce);
  const [intentPrompted, setIntentPrompted] = useState(
    () => isIntentPrompted() || Boolean(useResumeStore.getState().searchIntent),
  );
  const resolveIntentPrompt = useCallback(() => {
    markIntentPrompted();
    setIntentPrompted(true);
  }, []);
  const [storedResumeData, setResumeData] = useState(() => {
    if (typeof window === "undefined") return "";
    try {
      const stored = privateStorage.getItem(RESUME_STORAGE_KEY);
      if (!stored) return "";

      const parsed = JSON.parse(stored);
      if (!parsed || typeof parsed !== "object") return "";

      // Validate plainText is actual text, not binary/corrupted data
      const plainText = parsed.plainText;
      if (typeof plainText === "string" && plainText.length > 0) {
        // Relaxed binary data detection to prevent false positives
        // Only check for a high density of non-printable control characters (excluding whitespace)
        // eslint-disable-next-line no-control-regex
        const controlCharCount = (plainText.match(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g) || []).length;
        const isBinary = controlCharCount > plainText.length * 0.3; // Threshold: 30% control chars

        if (isBinary) {
          console.warn("Detected corrupted resume data in localStorage, clearing it");
          privateStorage.removeItem(RESUME_STORAGE_KEY);
          return "";
        }
      }

      return parsed;
    } catch (error) {
      console.warn("Failed to parse resume data from localStorage:", error);
      privateStorage.removeItem(RESUME_STORAGE_KEY);
      return "";
    }
  });
  const parsedResumeText = useResumeStore(state => state.parsedResumeText);
  const originalResume = useResumeStore(state => state.originalResume);
  const resumeData = useMemo(() =>
    storedResumeData && typeof storedResumeData === 'object'
      ? { ...storedResumeData, plainText: parsedResumeText === '' && !originalResume
          ? storedResumeData.plainText : parsedResumeText ?? storedResumeData.plainText }
      : storedResumeData,
  [storedResumeData, parsedResumeText, originalResume]);
  const libraryEntries = useResumeLibraryStore((state) => state.entries);
  const activeResumeId = useResumeLibraryStore((state) => state.activeResumeId);
  const libraryInitialized = useResumeLibraryStore((state) => state.initialized);
  const initializeResumeLibrary = useResumeLibraryStore((state) => state.initialize);
  const activateLibraryResume = useResumeLibraryStore((state) => state.activateResume);
  const projectedResumeId = useRef<string | null>(null);
  const [resumeSwitchNotice, setResumeSwitchNotice] = useState<string | null>(null);
  const switchNoticeFrame = useRef<number | null>(null);
  const hasResume = Boolean(resumeData?.plainText);
  const { setWorkflowState: setHRSuperSaudWorkflowState } = useHRSuperSaud();
  const resumeGateReason = t(
    "workspace.resumeGateHint",
    "Upload a resume first to unlock Match, Optimize, Export, and More tools."
  );
  const mobileWorkflowGateReason = t(
    "workspace.mobileWorkflow.lockedHelper",
    "Upload a resume first to unlock the next steps."
  );

  // Feature flags gate tab visibility BEFORE hasResume/isPremium/guest logic —
  // flag check is always the outermost condition. Flag-less tabs (resume,
  // more-tools) are core and always pass this filter.
  const flags = useFeatureFlags();
  const isFlagEnabled = useCallback(
    (tab: { flag?: FeatureFlagName }) => !tab.flag || flags[tab.flag],
    [flags]
  );

  // Memoize tabs to avoid recreating on every render
  const tabs = useMemo<Tab[]>(
    () => {
      const baseTabs = getTabsConfig(t).filter(isFlagEnabled);
      const visibleTabs = hasResume
        ? baseTabs.filter((tab) => PRIMARY_TAB_VALUES.includes(tab.value))
        : baseTabs.filter(
            (tab) => PRE_UPLOAD_TAB_VALUES.has(tab.value) || RESUME_OPTIONAL_TAB_VALUES.has(tab.value),
          );

      // A tab carrying `disabledReason` is refused by handleTabChange, so the
      // resume-optional tools must not carry one — otherwise they are listed and
      // still unreachable, which is worse than being hidden.
      return visibleTabs.map((tab) =>
        !hasResume && !isReachableWithoutResume(tab.value)
          ? { ...tab, disabledReason: resumeGateReason }
          : tab
      );
    },
    [hasResume, isFlagEnabled, resumeGateReason, t]
  );
  const mobilePrimarySteps = useMemo<MobileWorkflowItem[]>(() => {
    const mobileLabels = {
      resume: t("workspace.mobileWorkflow.steps.resume", "Resume"),
      "truth-check": t("workspace.mobileWorkflow.steps.truthCheck", "Truth Check"),
      match: t("workspace.mobileWorkflow.steps.match", "Match"),
      optimize: t("workspace.mobileWorkflow.steps.optimize", "Optimize"),
      templates: t("workspace.mobileWorkflow.steps.exportPipeline", "Export / Pipeline"),
      "more-tools": t("workspace.mobileWorkflow.moreTools", "More tools"),
    };

    return getTabsConfig(t).reduce<MobileWorkflowItem[]>((acc, tab) => {
      if (!isFlagEnabled(tab) || !MOBILE_PRIMARY_TAB_VALUES.includes(tab.value)) return acc;
      acc.push({
        ...tab,
        label: mobileLabels[tab.value] ?? tab.label,
        disabledReason: !hasResume && !isReachableWithoutResume(tab.value) ? mobileWorkflowGateReason : undefined,
      });
      return acc;
    }, []);
  }, [hasResume, isFlagEnabled, mobileWorkflowGateReason, t]);
  const mobileSecondarySteps = useMemo<MobileWorkflowItem[]>(
    () =>
      // Listed without a gate of their own: the ones that work without a resume
      // (RESUME_OPTIONAL_TAB_VALUES) open, and the rest are refused by
      // handleTabChange with the reason said out loud. That refusal is the part
      // that used to be missing — the tab was set and then silently bounced back
      // by the redirect, which is why Pipeline read as invisible.
      getTabsConfig(t).reduce<MobileWorkflowItem[]>((acc, tab) => {
        if (isFlagEnabled(tab) && MOBILE_SECONDARY_TAB_VALUES.includes(tab.value)) {
          acc.push({ ...tab });
        }
        return acc;
      }, []),
    [isFlagEnabled, t]
  );
  const [viewTextModalOpen, setViewTextModalOpen] = useState(false);
  const [jobDescription, setJobDescriptionState] = useState(() => {
    if (typeof window === "undefined") return "";
    return privateStorage.getItem(JOB_STORAGE_KEY) || "";
  });
  const [matchAnalysis, setMatchAnalysis] = useState<MatchResult | null>(null);
  const [historicalMatch, setHistoricalMatch] = useState<{ status: 'legacy' | 'outdated'; result: MatchResult } | null>(null);
  const matchRequest = useRef<MatchRequest | null>(null);
  const matchAssessments = useRef(new Map<string, AssessmentRecord<MatchResult>>());
  const matchResumeText = resumeData?.plainText ?? '';
  const matchLanguage = i18n.language === 'ar' ? 'ar' : 'en';
  const latestMatchInput = useRef<AssessmentInput>({ resumeText: matchResumeText, jobDescription,
    language: matchLanguage, kind: 'match', rubricVersion: MATCH_RUBRIC_VERSION, isOptimized: false });
  latestMatchInput.current = { resumeText: matchResumeText, jobDescription,
    language: matchLanguage, kind: 'match', rubricVersion: MATCH_RUBRIC_VERSION, isOptimized: false };
  const invalidateMatch = useCallback(() => {
    matchRequest.current = null;
    setMatchAnalysis(null);
    setIsAnalyzing(false);
    setFlowProgress(0);
    setExtractedMetadata(null);
    setActiveJobApplicationId(null);
    setActiveJobApplication(null);
    setPendingAttachment(null);
    setExportedJobApplicationId(null);
    const store = useResumeStore.getState();
    store.setBaselineMatchScore(null);
    store.setOptimizationMetrics({ beforeScore: null });
  }, []);
  const setJobDescription = useCallback((text: string) => {
    latestMatchInput.current = { ...latestMatchInput.current, jobDescription: text };
    if (matchRequest.current?.input.jobDescription !== text) invalidateMatch();
    setJobDescriptionState(text);
  }, [invalidateMatch]);

  // Invalidate before paint. A handler may already own this input while hashing.
  useLayoutEffect(() => {
    const input = latestMatchInput.current;
    if (sameMatchInput(matchRequest.current?.input, input)) return;
    invalidateMatch();
    if (!input.resumeText || !input.jobDescription) return;
    const request: MatchRequest = { id: crypto.randomUUID(), input };
    matchRequest.current = request;
    void createAssessmentContext(input).then(context => {
      if (matchRequest.current !== request || !sameMatchInput(request.input, latestMatchInput.current)) return;
      request.context = context;
      const remembered = matchAssessments.current.get(context.key);
      const saved = remembered ? { status: 'current' as const, assessment: remembered } : loadStoredMatchAssessment(context);
      if (saved?.status === 'current' && saved.assessment.jobSnapshot === input.jobDescription) {
        matchAssessments.current.set(context.key, saved.assessment);
        setHistoricalMatch(null);
        setMatchAnalysis(saved.assessment.result);
        useResumeStore.getState().setBaselineMatchScore(saved.assessment.result.score);
        useResumeStore.getState().setOptimizationMetrics({ beforeScore: saved.assessment.result.score, hasJobDescription: true });
      } else if (saved) {
        setHistoricalMatch({ status: saved.status === 'legacy' ? 'legacy' : 'outdated',
          result: saved.status === 'legacy' ? saved.analysis : saved.assessment.result });
      } else {
        setHistoricalMatch(null);
      }
    }).catch(() => { /* Restoration must never trigger a paid request. */ });
  }, [matchResumeText, jobDescription, matchLanguage, invalidateMatch]);
  useEffect(() => () => { matchRequest.current = null; }, []);
  const [truthCheckResult, setTruthCheckResult] = useState<ResumeTruthCheckResult | null>(() =>
    loadCachedTruthCheck(
      typeof resumeData?.plainText === "string" ? resumeData.plainText : "",
      loadPersistentHardStops(),
      i18n.language,
    )
  );
  /**
   * The optimize deliverable, restored from the store rather than starting empty.
   *
   * These three lived in component-local state while the SCORES derived from them
   * were persisted to the store, so navigating to a route like /pricing unmounted
   * MainContent and came back showing a match score and keyword chips with no
   * rewrite cards behind them. That is what "I left the page and came back and saw
   * nothing" actually was.
   */
  const [optimizations, setOptimizations] = useState(
    [] as OptimizationResult[],
  );
  const [optimizationData, setOptimizationData] = useState(
    null as unknown,
  );
  const [optimizeAssessmentCurrent, setOptimizeAssessmentCurrent] = useState(false);
  const [optimizeAssessmentKey, setOptimizeAssessmentKey] = useState<string | null>(null);
  const [optimizationKeywords, setOptimizationKeywords] = useState(
    () => ({ add: [], remove: [], neutral: [] } as { add: string[]; remove: string[]; neutral: string[] }),
  );
  const resultsByResume = useRef(new Map<string, {
    match: typeof matchAnalysis;
    truth: typeof truthCheckResult;
    job: typeof jobDescription;
    cards: typeof optimizations;
    optimization: typeof optimizationData;
    keywords: typeof optimizationKeywords;
    optimizeRun: ReturnType<typeof useResumeStore.getState>['optimizeRun'];
    optimizationMetrics: ReturnType<typeof useResumeStore.getState>['optimizationMetrics'];
    analysisCache: ReturnType<typeof useResumeStore.getState>['analysisCache'];
    storeOptimizations: ReturnType<typeof useResumeStore.getState>['optimizations'];
    evidenceSources: ReturnType<typeof useResumeStore.getState>['evidenceSources'];
    keywordSuggestions: ReturnType<typeof useResumeStore.getState>['keywordSuggestions'];
    optimizationOrigin: ReturnType<typeof useResumeStore.getState>['optimizationOrigin'];
    baselineMatchScore: ReturnType<typeof useResumeStore.getState>['baselineMatchScore'];
    showOptimized: ReturnType<typeof useResumeStore.getState>['showOptimized'];
    jobVariants: ReturnType<typeof useResumeStore.getState>['jobVariants'];
    activeVariantId: ReturnType<typeof useResumeStore.getState>['activeVariantId'];
  }>());
  const preUploadSnapshotKey = useRef<string | null>(null);

  const snapshotActiveResumeResults = useCallback((beforeUpload = false) => {
    const state = useResumeLibraryStore.getState();
    const previous = state.entries.find(entry => entry.id === projectedResumeId.current);
    if (!previous) return;
    const key = `${previous.id}:${previous.fingerprint}`;
    const store = useResumeStore.getState();
    resultsByResume.current.set(key, {
      match: matchAnalysis, truth: truthCheckResult, job: jobDescription,
      cards: optimizations, optimization: optimizationData, keywords: optimizationKeywords,
      optimizeRun: store.optimizeRun, optimizationMetrics: store.optimizationMetrics,
      analysisCache: store.analysisCache, storeOptimizations: store.optimizations, evidenceSources: store.evidenceSources,
      keywordSuggestions: store.keywordSuggestions, optimizationOrigin: store.optimizationOrigin,
      baselineMatchScore: store.baselineMatchScore, showOptimized: store.showOptimized,
      jobVariants: store.jobVariants, activeVariantId: store.activeVariantId,
    });
    if (beforeUpload) preUploadSnapshotKey.current = key;
  }, [matchAnalysis, truthCheckResult, jobDescription, optimizations, optimizationData, optimizationKeywords]);

  const confirmResumeSwitch = useCallback((name: string) => {
    if (switchNoticeFrame.current !== null) window.cancelAnimationFrame(switchNoticeFrame.current);
    switchNoticeFrame.current = window.requestAnimationFrame(() => {
      setResumeSwitchNotice(t('upload.library.switched', 'Using {{name}}', { name }));
      switchNoticeFrame.current = null;
    });
  }, [t]);
  useEffect(() => () => {
    if (switchNoticeFrame.current !== null) window.cancelAnimationFrame(switchNoticeFrame.current);
  }, []);

  /**
   * Adopt a run that finished while this component was not mounted.
   *
   * The initializers above read the store ONCE. Navigate away mid-run and the
   * promise keeps going and writes its cards through getState(); navigate back and
   * the new instance has already initialized empty and never sees them — the exact
   * "came back and saw nothing" symptom, now with a stored record claiming success.
   * Candidate edits also update the run, so its current cards replace provider
   * props only after the same assessment and input guards pass.
   */
  useEffect(() => {
    let active = true;
    const input: AssessmentInput = { resumeText: resumeData?.plainText || '', jobDescription,
      language: matchLanguage, kind: 'optimize', isOptimized: false, rubricVersion: OPTIMIZE_RUBRIC_VERSION };
    const adopt = async (run: OptimizeRunRecord | null) => {
      if (run?.status !== 'succeeded' || !run.assessment || run.assessment.jobSnapshot !== input.jobDescription) return;
      const context = await createAssessmentContext(input);
      if (!active || !sameMatchInput(input, latestOptimizeInput.current) ||
        useResumeStore.getState().optimizeRun !== run || run.assessment.context.key !== context.key) return;
      const cards = (run.cards ?? []) as typeof optimizations;
      if (cards.length === 0) return;
      setOptimizations(cards);
      setOptimizationData((current) => current ?? run.data ?? null);
      setOptimizationKeywords((current) =>
        current.add.length || current.remove.length || current.neutral.length
          ? current
          : run.keywords ?? current,
      );
      setOptimizeAssessmentCurrent(true);
      setOptimizeAssessmentKey(context.key);
    };

    void adopt(useResumeStore.getState().optimizeRun).catch(() => { /* No paid restoration on context failure. */ });
    const unsubscribe = useResumeStore.subscribe((state, previous) => {
      if (state.optimizeRun !== previous.optimizeRun) void adopt(state.optimizeRun).catch(() => {});
    });
    return () => { active = false; unsubscribe(); };
  }, [resumeData?.plainText, jobDescription, matchLanguage]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isTruthChecking, setIsTruthChecking] = useState(false);
  const [isOptimizing, setIsOptimizing] = useState(false);
  const optimizeRequest = useRef<OptimizeRequest | null>(null);
  const latestOptimizeContext = useRef<AssessmentContext | null>(null);
  const optimizeInput: AssessmentInput = { resumeText: resumeData?.plainText || '', jobDescription,
    language: matchLanguage, kind: 'optimize', isOptimized: false, rubricVersion: OPTIMIZE_RUBRIC_VERSION };
  const latestOptimizeInput = useRef(optimizeInput);
  latestOptimizeInput.current = optimizeInput;
  const previousOptimizeInput = useRef(optimizeInput);
  const isCurrentOptimize = useCallback((request: OptimizeRequest) =>
    getPrivateSessionRevision() === sessionRevision && optimizeRequest.current === request &&
    sameMatchInput(request.input, latestOptimizeInput.current) &&
    Boolean(request.context && latestOptimizeContext.current &&
      canAcceptAssessment(optimizeRequest.current?.id ?? null, request.id,
        request.context, latestOptimizeContext.current)), [sessionRevision]);
  const [previewUsed, setPreviewUsed] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [aiDebug, setAiDebug] = useState<AiDebugSnapshot | null>(null);
  const [activeJobApplicationId, setActiveJobApplicationId] = useState<string | null>(null);
  const [activeJobApplication, setActiveJobApplication] = useState<JobApplication | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<{ filePath: string; fileName: string } | null>(null);
  const [exportedJobApplicationId, setExportedJobApplicationId] = useState<string | null>(null);
  const [extractedMetadata, setExtractedMetadata] = useState<ExtractedJobMetadata | null>(null);
  // Clarification interrogation state
  const [isInterrogating, setIsInterrogating] = useState(false);
  const [optimizationFailure, setOptimizationFailure] = useState<string | null>(null);
  const [optimizationReference, setOptimizationReference] = useState<string | null>(null);
  const [noVerifiedEdits, setNoVerifiedEdits] = useState(false);
  const [optimizationPending, setOptimizationPending] = useState(false);
  const [clarificationError, setClarificationError] = useState<string | null>(null);
  const completedClarificationContext = useRef('');
  const retryOptimizeArgs = useRef<{ mode: string; freePreview?: boolean; recovery?: {
    workHistory?: WorkEntry[]; userClarifications?: string; userHardStops?: string[];
  } } | null>(null);
  const [isCheckingClarifications, setIsCheckingClarifications] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [clarificationQuestions, setClarificationQuestions] = useState<ClarificationQuestion[]>([]);
  const clarificationHistory = useRef<ClarificationHistoryEntry[]>([]);
  const [clarificationRound, setClarificationRound] = useState(1);
  const [clarificationDraft, setClarificationDraft] = useState<ClarificationAnswers>({});
  const clarificationBusy = useRef(false);
  const clarificationContext = useRef('');
  const [pendingOptimizeArgs, setPendingOptimizeArgs] = useState<{
    request: OptimizeRequest;
    mode: string;
    workHistory?: WorkEntry[];
    persistentHardStops?: string[];
    freePreview?: boolean;
  } | null>(null);
  const pendingOptimizeContinuation = useRef<PendingOptimizeContinuation | null>(null);
  useLayoutEffect(() => {
    if (sameMatchInput(previousOptimizeInput.current, latestOptimizeInput.current)) return;
    previousOptimizeInput.current = latestOptimizeInput.current;
    optimizeRequest.current = null;
    latestOptimizeContext.current = null;
    setIsOptimizing(false);
    setIsCheckingClarifications(false);
    setIsRegenerating(false);
    setFlowProgress(0);
    setOptimizations([]);
    setOptimizationData(null);
    setOptimizationKeywords({ add: [], remove: [], neutral: [] });
    setOptimizeAssessmentCurrent(false);
    setOptimizeAssessmentKey(null);
    setOptimizationFailure(null);
    setClarificationError(null);
    completedClarificationContext.current = '';
    retryOptimizeArgs.current = null;
    clarificationBusy.current = false;
    pendingOptimizeContinuation.current?.resolve(null);
    pendingOptimizeContinuation.current = null;
  }, [optimizeInput.resumeText, optimizeInput.jobDescription, optimizeInput.language]);
  useEffect(() => {
    const context = JSON.stringify([resumeData?.plainText, jobDescription, i18n.language]);
    if (clarificationContext.current && clarificationContext.current !== context) {
      clarificationHistory.current = [];
      setClarificationQuestions([]);
      setClarificationDraft({});
      setClarificationRound(1);
      completedClarificationContext.current = '';
      setClarificationError(null);
      setIsInterrogating(false);
      setPendingOptimizeArgs(null);
      pendingOptimizeContinuation.current?.resolve(null);
      pendingOptimizeContinuation.current = null;
    }
    clarificationContext.current = context;
  }, [resumeData?.plainText, jobDescription, i18n.language]);
  useEffect(() => () => {
    optimizeRequest.current = null;
    pendingOptimizeContinuation.current?.resolve(null);
    pendingOptimizeContinuation.current = null;
  }, []);
  const toastTimers = useRef(new Map());
  const isDev = import.meta.env.DEV;

  useEffect(() => {
    if (!user || !guestMode || typeof window === "undefined") return;
    privateStorage.removeItem(GUEST_MODE_STORAGE_KEY);
    window.dispatchEvent(new Event(GUEST_MODE_CHANGED_EVENT));
    setGuestMode(false);
  }, [guestMode, user]);

  const enterGuestMode = useCallback(() => {
    if (typeof window !== "undefined") {
      privateStorage.setItem(GUEST_MODE_STORAGE_KEY, "true");
      privateStorage.setItem("watheq:landingSeen", "true");
      window.dispatchEvent(new Event(GUEST_MODE_CHANGED_EVENT));
    }
    analytics.trackGuestPreviewStarted("landing_preview");
    setGuestMode(true);
    setActiveTab("resume");
  }, []);

  // Landing "Get started" for a signed-out visitor. A brand-new user (onboarding flag
  // on, not yet onboarded) is routed into the first-run onboarding chat first — App
  // owns that gate and opens it on the ENTER_ONBOARDING_EVENT. Returning/onboarded
  // users (or when the flag is off) skip straight into the guest workspace.
  const handleLandingGetStarted = useCallback(() => {
    if (flags.onboardingChat && !isOnboarded()) {
      if (typeof window !== "undefined") {
        privateStorage.setItem("watheq:landingSeen", "true");
        window.dispatchEvent(new Event("watheq:enter-onboarding"));
      }
      analytics.trackGuestPreviewStarted("landing_preview");
      return;
    }
    enterGuestMode();
  }, [enterGuestMode, flags.onboardingChat]);

  const exitGuestMode = useCallback(() => {
    if (typeof window !== "undefined") {
      privateStorage.removeItem(GUEST_MODE_STORAGE_KEY);
      window.dispatchEvent(new Event(GUEST_MODE_CHANGED_EVENT));
    }
    setGuestMode(false);
    setActiveTab("resume");
  }, []);

  const resetPipelineContext = useCallback(() => {
    setActiveJobApplicationId(null);
    setActiveJobApplication(null);
    setPendingAttachment(null);
    setExportedJobApplicationId(null);
    setExtractedMetadata(null);
  }, []);

  useEffect(() => {
    const document = resumeData && typeof resumeData === 'object' ? resumeData : null;
    const parsedResume = document?.data?.basics
      ? document.data
      : useResumeStore.getState().originalResume;
    const plainText = typeof document?.plainText === 'string'
      ? document.plainText
      : useResumeStore.getState().parsedResumeText || '';
    void initializeResumeLibrary(parsedResume && plainText ? {
      parsedResume,
      plainText,
      sourceFileName: document?.fileName,
    } : null);
  }, [initializeResumeLibrary, resumeData]);

  useEffect(() => {
    if (!libraryInitialized) return;
    const active = libraryEntries.find(entry => entry.id === activeResumeId);
    if (!active) {
      if (projectedResumeId.current) {
        resetAnalyticsFlow();
        projectedResumeId.current = null;
        setResumeData('');
        useResumeStore.getState().resetForNewUpload();
      }
      return;
    }
    if (projectedResumeId.current === active.id) return;
    resetAnalyticsFlow();

    const previous = libraryEntries.find(entry => entry.id === projectedResumeId.current);
    const previousKey = previous ? `${previous.id}:${previous.fingerprint}` : null;
    if (previous && previousKey !== preUploadSnapshotKey.current) snapshotActiveResumeResults();
    preUploadSnapshotKey.current = null;
    const restored = resultsByResume.current.get(`${active.id}:${active.fingerprint}`);
    setResumeSwitchNotice(t('upload.library.switching', 'Updating results for {{name}}…', { name: active.name }));

    const currentText = resumeData && typeof resumeData === 'object' && typeof resumeData.plainText === 'string'
      ? resumeData.plainText
      : '';
    projectedResumeId.current = active.id;
    if (previous === undefined && currentText && fingerprintResume(currentText) === active.fingerprint) {
      setTruthCheckResult(loadCachedTruthCheck(active.plainText, loadPersistentHardStops(), i18n.language));
      // Match and optimization restoration use the complete assessment context.
      confirmResumeSwitch(active.name);
      return;
    }

    const document = {
      data: structuredClone(active.parsedResume),
      plainText: active.plainText,
      fileName: active.sourceFileName || active.name,
    };
    setResumeData(document);
    setIsAnalyzing(false);
    setIsTruthChecking(false);
    setIsOptimizing(false);
    const resumeStore = useResumeStore.getState();
    resumeStore.resetForNewUpload();
    resumeStore.setOriginalResume(document.data);
    resumeStore.setParsedResumeText(document.plainText);
    if (restored) useResumeStore.setState({
      optimizationMetrics: restored.optimizationMetrics,
      analysisCache: restored.analysisCache,
      optimizations: restored.storeOptimizations,
      evidenceSources: restored.evidenceSources,
      keywordSuggestions: restored.keywordSuggestions,
      optimizationOrigin: restored.optimizationOrigin,
      baselineMatchScore: restored.baselineMatchScore,
      showOptimized: restored.showOptimized,
      jobVariants: restored.jobVariants,
      activeVariantId: restored.activeVariantId,
    });
    setMatchAnalysis(null);
    setTruthCheckResult(restored?.truth ?? null);
    setJobDescription(restored?.job ?? '');
    setOptimizations([]);
    setOptimizationData(null);
    setOptimizationKeywords({ add: [], remove: [], neutral: [] });
    resumeStore.setOptimizeRun(restored?.optimizeRun ?? null);
    if (typeof window !== 'undefined') privateStorage.removeItem(TRUTH_CHECK_STORAGE_KEY);
    resetPipelineContext();
    confirmResumeSwitch(active.name);
  }, [activeResumeId, libraryEntries, libraryInitialized, resetPipelineContext, resumeData, snapshotActiveResumeResults, jobDescription, setJobDescription, i18n.language, t, confirmResumeSwitch]);

  const savedJobContext = JSON.stringify([user?.id, jobDescription, currentLibraryResumeKey()]);
  const latestSavedJobContext = useRef(savedJobContext);
  latestSavedJobContext.current = savedJobContext;
  const handleJobSavedToPipeline = useCallback((application: JobApplication) => {
    if (savedJobContext !== latestSavedJobContext.current || getPrivateSessionRevision() !== sessionRevision) return;
    setActiveJobApplicationId(application.id);
    setActiveJobApplication(application);
    setPendingAttachment(null);
    setExportedJobApplicationId(null);
  }, [savedJobContext, sessionRevision]);

  // Silent pipeline automation: every successfully analyzed job for a signed-in
  // user lands in the pipeline as 'saved' (createJobApplication dedupes
  // company+title within 7 days server-side, so re-analyses update one row).
  const autoSaveJobToPipeline = useCallback(
    async (metadata: ExtractedJobMetadata | null, matchScore: number | null, jobText: string, isCurrent: () => boolean) => {
      if (!isCurrent() || !shouldAutoSaveJob({ isSignedIn: Boolean(user), isGuestMode, metadata }) || !metadata) return;
      try {
        const { data, error, isDuplicate } = await createJobApplication({
          company_name: metadata.companyName ?? null,
          job_title: metadata.jobTitle ?? null,
          job_description: jobText,
          location: metadata.location ?? null,
          employment_type: metadata.employmentType ?? null,
          seniority: metadata.seniority ?? null,
          sector: metadata.sector ?? null,
          match_score: matchScore,
          status: "saved",
          metadata: { autoSaved: true, extractionConfidence: metadata.confidence ?? null },
        }, { duplicateStrategy: 'preserve_user_fields' });
        if (!isCurrent()) return;
        if (error || !data) {
          console.warn("[MainContent] Pipeline auto-save failed (non-fatal)");
          return;
        }
        setActiveJobApplicationId(data.id);
        setActiveJobApplication(data);
        analytics.trackPipelineJobSaved({ is_duplicate: Boolean(isDuplicate), auto: true });
      } catch {
        if (isCurrent()) console.warn("[MainContent] Pipeline auto-save failed (non-fatal)");
      }
    },
    [user, isGuestMode]
  );

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
    const timer = toastTimers.current.get(id);
    if (timer) {
      const host = typeof window !== "undefined" ? window : globalThis;
      host.clearTimeout?.(timer);
      toastTimers.current.delete(id);
    }
  }, []);

  const pushToast = useCallback(
    (toast, options: { id?: string } = {}) => {
      const { toastId, ...toastPayload } = toast ?? {};
      const id = options.id ?? toastId ?? getId();
      const next = { id, ...toastPayload };
      // Replace in place when this id is already showing (a phase update replacing
      // its own toast), otherwise append and drop the oldest beyond the cap.
      setToasts((previous) => {
        const existingIndex = previous.findIndex((entry) => entry.id === id);
        if (existingIndex !== -1) {
          const updated = [...previous];
          updated[existingIndex] = next;
          return updated;
        }
        return [...previous, next].slice(-MAX_VISIBLE_TOASTS);
      });
      const lifetime = toast?.type === "danger" ? 6000 : 4200;
      const host = typeof window !== "undefined" ? window : globalThis;
      const existing = toastTimers.current.get(id);
      if (existing) {
        host.clearTimeout?.(existing);
      }
      const timer = scheduleTimeout(() => dismissToast(id), lifetime);
      toastTimers.current.set(id, timer);
      return id;
    },
    [dismissToast]
  );

  useEffect(() => {
    if (!resumeSwitchNotice) return;
    pushToast({ type: "info", title: resumeSwitchNotice }, { id: "resume-switch" });
  }, [pushToast, resumeSwitchNotice]);

  /**
   * Say so when a run did not survive the page.
   *
   * A run still marked 'running' at mount cannot be in flight — the promise driving
   * it died with the previous page — so the only honest thing to report is that it
   * was interrupted. Without this the user came back to a quiet screen and had to
   * infer the failure, which is exactly what was reported.
   */
  useEffect(() => {
    const store = useResumeStore.getState();
    const run = store.optimizeRun;
    // A run this page started may still be in flight — only a record left behind by
    // a previous page load proves it was interrupted.
    if (run?.status !== 'running') return;
    if (run.pageSessionId === PAGE_SESSION_ID) return;

    store.setOptimizeRun({
      status: 'failed',
      finishedAt: new Date().toISOString(),
      error: 'interrupted',
    });

    pushToast(
      {
        type: 'warning',
        title: t('toasts.optimizeInterrupted', 'That optimization did not finish'),
        description: t('toasts.optimizeInterruptedDesc', {
          // Phase ids are machine names ('ai_processing'); dropped into a sentence
          // they read as a leak, and in Arabic as an English token mid-sentence.
          // Only ever interpolate translated copy.
          phase: t(
            `toasts.optimizePhase.${run.phase ?? 'generic'}`,
            t('toasts.optimizePhase.generic', 'processing'),
          ),
          defaultValue:
            'It stopped while {{phase}} because the page was closed. Check your credit balance, then run it again.',
        }),
      },
      { id: TOAST_IDS.optimize },
    );
    // Mount only: this asks what happened BEFORE this render, and must not re-fire.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const handleStorageError = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string; code?: string }>).detail;
      if (detail?.key !== "resume-storage" || detail.code !== "quota_exceeded") return;

      pushToast({
        type: "warning",
        title: t("toasts.storageSaveFailedTitle", "Could not save locally"),
        description: t(
          "toasts.storageSaveFailedDesc",
          "Your latest change is available for this session but could not be persisted in this browser."
        ),
      });
    };

    window.addEventListener("watheq:storage-error", handleStorageError);
    return () => window.removeEventListener("watheq:storage-error", handleStorageError);
  }, [pushToast, t]);

  const handleUploadToast = useCallback(
    (toast) => pushToast(toast, { id: TOAST_IDS.upload }),
    [pushToast]
  );

  const guestProtectedActionTitle = t(
    "workspace.guest.protectedActionTitle",
    "Sign in required"
  );
  const guestProtectedActionDescription = t(
    "workspace.guest.protectedActionDesc",
    "Sign in to run AI analysis and save your progress."
  );
  const requireSignInForGuestAction = useCallback(() => {
    analytics.trackGuestPreviewLimitHit({
      source: "protected_action",
      status: 401,
    });
    pushToast({
      type: "warning",
      title: guestProtectedActionTitle,
      description: guestProtectedActionDescription,
    });
  }, [guestProtectedActionDescription, guestProtectedActionTitle, pushToast]);

  useEffect(() => {
    const host = typeof window !== "undefined" ? window : globalThis;
    const timers = toastTimers.current;
    return () => {
      timers.forEach((timer) => {
        host.clearTimeout?.(timer);
      });
      timers.clear();
    };
  }, []);

  // Listen for referral credit notifications
  useEffect(() => {
    const handleReferralCredits = (event) => {
      const { creditsAdded } = event.detail;
      pushToast({
        title: t('credits.referralEarned', '🎉 Referral Bonus Earned!'),
        description: t('credits.referralEarnedDesc', `You earned ${creditsAdded} credits from a successful referral. Keep sharing!`),
        type: 'success',
      });
    };

    window.addEventListener('referralCreditsEarned', handleReferralCredits);
    return () => {
      window.removeEventListener('referralCreditsEarned', handleReferralCredits);
    };
  }, [pushToast, t]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get('start') === 'match') {
      if (loading) return;
      if (!user) enterGuestMode();
      privateStorage.setItem(TAB_STORAGE_KEY, 'resume');
      setActiveTab('resume');
      const url = new URL(window.location.href);
      url.searchParams.delete('start');
      window.history.replaceState(window.history.state, '', url);
      return;
    }
    const storedTab = privateStorage.getItem(TAB_STORAGE_KEY);
    if (storedTab && tabs.some((tab) => tab.value === storedTab)) {
      setActiveTab(storedTab);
    }

  }, [tabs, enterGuestMode, loading, user]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setPreviewUsed(privateStorage.getItem("watheq:previewQuotaUsed") === "true");
  }, []);

  // Persist resume data to localStorage
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (resumeData && resumeData.plainText) {
      try {
        privateStorage.setItem(RESUME_STORAGE_KEY, JSON.stringify(resumeData));
      } catch (error) {
        console.warn("Failed to save resume to localStorage:", error);
      }
    }
  }, [resumeData]);

  useEffect(() => {
    setHRSuperSaudWorkflowState(hasResume ? "resumeUploaded" : "noResume");
  }, [hasResume, setHRSuperSaudWorkflowState]);

  // Persist job description to localStorage
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (jobDescription) {
      privateStorage.setItem(JOB_STORAGE_KEY, jobDescription);
    }
  }, [jobDescription]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setJobDescription(privateStorage.getItem(JOB_STORAGE_KEY) || "");
  }, [variantRestoreNonce, setJobDescription]);

  // Warn user before closing tab with unsaved changes
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // Check if there are applied optimizations that might not be exported
      const hasUnsavedChanges = optimizations.some((o) => o.applied);

      if (hasUnsavedChanges) {
        e.preventDefault();
        e.returnValue = t(
          "workspace.unsavedChanges",
          "You have applied optimizations that may not be saved. Are you sure you want to leave?"
        );
        return e.returnValue;
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [optimizations, t]);

  // Show session recovery toast on mount if data was restored
  // Session recovery removed - was showing incorrect dates
  // Data is auto-loaded from Zustand persist, no toast needed
  useEffect(() => {
    // Reserved for future session recovery implementation
  }, []);

  const handleTabChange = useCallback((value) => {
    const targetTab = tabs.find((tab) => tab.value === value);
    // The requirement decides this, not membership of `tabs`. `tabs` never holds
    // the secondary tools, so a gated one used to fall through to setActiveTab and
    // get bounced back by the redirect with nothing said — the same silent no-op
    // the mobile nav produced, and the reason a locked entry in the More tools
    // panel appeared to do nothing at all.
    const refused = targetTab?.disabledReason ?? (!hasResume && !isReachableWithoutResume(value) ? resumeGateReason : null);

    if (refused) {
      pushToast({
        type: "warning",
        title: t("workspace.resumeRequiredTitle", "Resume required"),
        description: refused,
      });
      return;
    }

    setActiveTab(value);
    if (typeof window !== "undefined") {
      privateStorage.setItem(TAB_STORAGE_KEY, value);
    }
  }, [hasResume, pushToast, resumeGateReason, t, tabs]);

  /**
   * Hand a posting from the Job Feed to the Match tab.
   *
   * Storing the description and switching tabs is the whole hand-off: MatchSection
   * seeds its editor from `watheq:lastJobDescription` when it mounts, and it mounts
   * on arrival because the tabs render conditionally. Deliberately does NOT start
   * the analysis — that spends one of the user's credits on a posting they have
   * only just clicked, and the Match tab already has the button for it.
   */
  const [pendingFeedDescription, setPendingFeedDescription] = useState<string | null>(null);
  const matchDescription = activeResumeId && projectedResumeId.current !== activeResumeId ? '' : jobDescription;
  useEffect(() => {
    if (pendingFeedDescription === null) return;
    if (flags.aiMatch) {
      if (activeTab !== 'match' || !matchDescription) reportUserOutcome('job_handoff_missing');
      else if (matchDescription !== pendingFeedDescription) reportUserOutcome('job_handoff_mismatch');
    }
    setPendingFeedDescription(null);
  }, [pendingFeedDescription, activeTab, flags.aiMatch, matchDescription]);

  const handleFeedMatchPosting = useCallback(
    ({ jobDescription: postingDescription, companyName, jobTitle, match }: { jobDescription: string; companyName: string; jobTitle: string; match?: MatchResult }) => {
      if (!hasResume) {
        handleTabChange("match");
        return;
      }

      const trimmed = (postingDescription || "").trim();

      // Some boards publish a title and an apply link with no readable body. Sending
      // the user to an empty Match tab would look like the button did nothing.
      if (!trimmed) {
        pushToast({
          type: "warning",
          title: t("jobFeed.errors.noDescription", "That posting has no description to match against."),
          description: t("jobFeed.errors.noDescriptionHint", "Open the posting and paste its text into the Match tab."),
        });
        return;
      }

      setPendingFeedDescription(trimmed);
      setJobDescription(trimmed);
      if (typeof window !== "undefined") {
        privateStorage.setItem(JOB_STORAGE_KEY, trimmed);
      }

      // Reuse the feed's verified comparison for the selected resume. This is the
      // same AI contract as Match, so opening the result does not spend a credit.
      //
      // MatchSection hides its job-description editor entirely whenever results
      // exist (the `hasResults` gate), so arriving with a stale analysis showed the
      // old posting's score and no visible JD box — the hand-off looked like it had
      // only navigated, when in fact it had pasted the description behind a results
      // view for a different job.
      if (match) {
        // Feed verification is bounded and does not carry a complete assessment
        // context. Keep it inspectable without promoting it to a current result.
        setMatchAnalysis(null);
        matchRequest.current = { id: crypto.randomUUID(), input: { ...latestMatchInput.current, jobDescription: trimmed } };
        setHistoricalMatch({ status: 'legacy', result: match });
        clearStoredMatchAnalysis();
      } else {
        setMatchAnalysis(null);
        clearStoredMatchAnalysis();
      }
      // Every other "this is a different job now" path pairs those two with this
      // (confirmDeleteAllData, handleClearResume, handleClearMatch, new upload).
      // Without it activeJobApplicationId still points at the PREVIOUS posting, and
      // the Optimize tab — reachable straight away, gated only on hasResume — would
      // attach an export or mark applied against the wrong pipeline row.
      resetPipelineContext();
      // Tracked after the empty-description guard, so the count is hand-offs that
      // happened. This is the only way to tell a match the feed sent from one the
      // user pasted, which is the measure of whether the crawl earns its keep.
      analytics.track("job_feed_match_handoff", { company: companyName, title: jobTitle });
      handleTabChange("match");
    },
    [handleTabChange, hasResume, pushToast, resetPipelineContext, setJobDescription, setMatchAnalysis, t]
  );

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const handleNavigateTab = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: string }>).detail;
      if (detail?.tab) {
        handleTabChange(detail.tab);
      }
    };
    window.addEventListener("watheq:navigate-tab", handleNavigateTab);
    return () => window.removeEventListener("watheq:navigate-tab", handleNavigateTab);
  }, [handleTabChange]);

  // The tools that work without a CV stay put; everything else goes back to
  // Upload, because it has nothing to show. Keep this in step with
  // RESUME_OPTIONAL_TAB_VALUES — a tab exempted here but not listed there (or the
  // reverse) is reachable and then thrown back, with nothing said to the user.
  useEffect(() => {
    if (!hasResume && !isReachableWithoutResume(activeTab)) {
      setActiveTab("resume");
      if (typeof window !== "undefined") {
        privateStorage.setItem(TAB_STORAGE_KEY, "resume");
      }
    }
  }, [activeTab, hasResume]);

  // If the active tab's feature flag is off, fall back to "resume". Mandatory:
  // a persisted `watheq:lastActiveTab` can point at a tab disabled via the dev
  // flags dashboard, which would otherwise leave a blank workspace.
  useEffect(() => {
    const activeTabConfig = getTabsConfig(t).find((tab) => tab.value === activeTab);
    if (activeTabConfig && !isFlagEnabled(activeTabConfig) && activeTab !== "resume") {
      setActiveTab("resume");
      if (typeof window !== "undefined") {
        privateStorage.setItem(TAB_STORAGE_KEY, "resume");
      }
    }
  }, [activeTab, isFlagEnabled, t]);

  const activeNavValue = SECONDARY_TAB_VALUES.has(activeTab) ? "more-tools" : activeTab;

  const hasNextTab = useMemo(() => {
    const index = tabs.findIndex((tab) => tab.value === activeNavValue);
    return index >= 0 && index < tabs.length - 1;
  }, [activeNavValue, tabs]);

  const handleContinue = useCallback(() => {
    if (activeNavValue === 'resume' && useResumeStore.getState().originalResume?.basics) {
      setActiveTab('truth-check');
      privateStorage.setItem(TAB_STORAGE_KEY, 'truth-check');
      return;
    }
    const index = tabs.findIndex((tab) => tab.value === activeNavValue);
    if (index >= 0 && index < tabs.length - 1) {
      handleTabChange(tabs[index + 1].value);
    }
  }, [activeNavValue, handleTabChange, tabs]);

  const workflowSteps = useMemo<WorkflowStep[]>(() => {
    const hasJobAd = jobDescription.trim().length > 0;
    const hasTruthCheck = Boolean(truthCheckResult);
    const hasMatch = Boolean(matchAnalysis);
    const hasOptimization = Boolean(optimizationData) || optimizations.length > 0;
    const isExportStep = activeTab === "templates" || activeTab === "pipeline";

    const gatedStatus = (status: WorkflowStepStatus): WorkflowStepStatus =>
      hasResume ? status : "locked";

    // Desktop stepper is a 4th nav surface — it must honor feature flags like
    // tabs/mobilePrimarySteps/mobileSecondarySteps do.
    const stepFlags: Record<string, FeatureFlagName | undefined> = {
      "truth-check": "truthCheck",
      match: "aiMatch",
      optimize: "optimize",
      export: "templatesExport",
    };

    const steps: WorkflowStep[] = [
      {
        id: "resume",
        label: t("workspace.stepper.resume", "Resume"),
        hint: t("workspace.stepper.resumeHint", "Upload or paste"),
        status: activeTab === "resume" ? "active" : hasResume ? "completed" : "active",
        targetTab: "resume",
      },
      {
        id: "truth-check",
        label: t("workspace.stepper.truthCheck", "Truth Check"),
        hint: t("workspace.stepper.truthCheckHint", "Verify claims"),
        status: gatedStatus(activeTab === "truth-check" ? "active" : hasTruthCheck ? "completed" : "upcoming"),
        targetTab: "truth-check",
        lockedReason: resumeGateReason,
      },
      {
        id: "match",
        label: t("workspace.stepper.match", "Match"),
        hint: hasMatch
          ? t("workspace.stepper.matchHintReady", "Match ready")
          : hasJobAd
            ? t("workspace.stepper.matchHint", "Analyze fit")
            : t("workspace.stepper.matchHintNoJobAd", "Add job ad"),
        status: gatedStatus(activeTab === "match" ? "active" : hasMatch ? "completed" : "upcoming"),
        targetTab: "match",
        lockedReason: resumeGateReason,
      },
      {
        id: "optimize",
        label: t("workspace.stepper.optimize", "Tailor"),
        hint: t("workspace.stepper.optimizeHint", "Adapt your CV for each role"),
        status: gatedStatus(activeTab === "optimize" ? "active" : hasOptimization ? "completed" : "upcoming"),
        targetTab: "optimize",
        lockedReason: resumeGateReason,
      },
      {
        id: "export",
        label: t("workspace.stepper.export", "Export & track"),
        hint: t("workspace.stepper.exportHint", "Save and track"),
        status: gatedStatus(isExportStep ? "active" : "upcoming"),
        targetTab: "templates",
        lockedReason: resumeGateReason,
      },
    ];

    return steps.filter((step) => {
      const flag = stepFlags[step.id];
      return !flag || flags[flag];
    });
  }, [activeTab, flags, hasResume, jobDescription, matchAnalysis, optimizationData, optimizations.length, resumeGateReason, t, truthCheckResult]);

  const persistPreviewUsage = useCallback(() => {
    if (typeof window === "undefined") return;
    privateStorage.setItem("watheq:previewQuotaUsed", "true");
    setPreviewUsed(true);
  }, []);

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const deleteConfirmPresence = useExitPresence(showDeleteConfirm);

  const handleClearAllData = useCallback(() => {
    // Show confirmation modal instead of deleting immediately
    setShowDeleteConfirm(true);
  }, []);

  const confirmDeleteAllData = useCallback(() => {
    if (typeof window === "undefined") return;

    // Clear all stored data
    privateStorage.removeItem(RESUME_STORAGE_KEY);
    privateStorage.removeItem(JOB_STORAGE_KEY);
    privateStorage.removeItem(TRUTH_CHECK_STORAGE_KEY);
    clearStoredMatchAnalysis();

    // Reset local state
    setResumeData("");
    setJobDescription("");
    setMatchAnalysis(null);
    setHistoricalMatch(null);
    setTruthCheckResult(null);
    setOptimizations([]);
    setOptimizationData(null);
    setOptimizationKeywords({ add: [], remove: [], neutral: [] });
    setOptimizeAssessmentCurrent(false);
    setOptimizeAssessmentKey(null);
    // The persisted run describes results that no longer exist. Leaving it behind
    // would let a stale record be restored, or reported as interrupted.
    useResumeStore.getState().setOptimizeRun(null);
    setActiveTab("resume");
    resetPipelineContext();

    // Reset persisted Zustand store state
    useResumeStore.getState().clearAll();
    void useResumeLibraryStore.getState().clearLibrary();

    setShowDeleteConfirm(false);

    pushToast({
      type: "success",
      title: t("toasts.dataClearedTitle"),
      description: t("toasts.dataClearedDesc"),
    });
  }, [pushToast, resetPipelineContext, setJobDescription, t]);

  const handleClearResume = useCallback(() => {
    resetAnalyticsFlow();
    if (typeof window === "undefined") return;
    // The store holds the parsed CV; this component holds the text that gates the
    // tabs. Clearing one and not the other left the app disagreeing with itself —
    // the Job Feed still offering role chips derived from a CV the user had just
    // cleared, beside a button offering to swap a file that was gone.
    // `resetForNewUpload` rather than `clearAll`: the target role is job-search
    // intent, not resume data, and the feed now runs on it with no CV at all.
    useResumeStore.getState().resetForNewUpload();
    privateStorage.removeItem(RESUME_STORAGE_KEY);
    privateStorage.removeItem(TRUTH_CHECK_STORAGE_KEY);
    clearStoredMatchAnalysis();
    setResumeData("");
    // Also clear dependent data
    setMatchAnalysis(null);
    setHistoricalMatch(null);
    setTruthCheckResult(null);
    setJobDescription("");
    setOptimizations([]);
    setOptimizationData(null);
    setOptimizationKeywords({ add: [], remove: [], neutral: [] });
    useResumeStore.getState().setOptimizeRun(null);
    resetPipelineContext();
    pushToast({ type: "success", title: t("toasts.resumeClearedTitle"), description: t("toasts.resumeClearedDesc") });
  }, [pushToast, resetPipelineContext, setJobDescription, t]);

  const handleClearMatch = useCallback(() => {
    clearStoredMatchAnalysis();
    setMatchAnalysis(null);
    setHistoricalMatch(null);
    setJobDescription("");
    resetPipelineContext();
    pushToast({ type: "success", title: t("toasts.matchClearedTitle"), description: t("toasts.matchClearedDesc") });
  }, [pushToast, resetPipelineContext, setJobDescription, t]);

  const handleClearOptimizations = useCallback(() => {
    // Clear local component state
    setOptimizations([]);
    setOptimizationData(null);
    setOptimizationKeywords({ add: [], remove: [], neutral: [] });
    setOptimizeAssessmentCurrent(false);
    setOptimizeAssessmentKey(null);
    useResumeStore.getState().setOptimizeRun(null);

    // Clear persisted Zustand state (survives refresh via localStorage)
    const store = useResumeStore.getState();
    store.setOptimizations([]);
    store.setOptimizationOrigin(null);
    store.resetOptimizationMetrics();
    store.setKeywordSuggestions([]);
    store.setShowOptimized(false);

    pushToast({ type: "success", title: t("toasts.optimizationsClearedTitle"), description: t("toasts.optimizationsClearedDesc") });
  }, [pushToast, t]);

  const normalizeResumePayload = useCallback((input) => {
    if (input && typeof input === "object") {
      // Handle legacy format with kind property
      if (input.kind === "upload") {
        const { file, storage } = input;
        return {
          parseInput: file,
          storage: storage && typeof storage === "object" ? storage : null,
          fileName: file?.name || "Uploaded Resume",
        };
      }

      if (input.kind === "text") {
        return {
          parseInput: input.value,
          storage: null,
          fileName: "Pasted Text",
        };
      }

      // Handle input from UploadSection.tsx which passes { file } or { plainText }
      // This is the CRITICAL FIX for the [object Object] bug
      if (input.file instanceof File) {
        return {
          parseInput: input.file,
          storage: null,
          fileName: input.file.name,
        };
      }

      if (typeof input.plainText === "string") {
        return {
          parseInput: input.plainText,
          storage: null,
          fileName: "Pasted Resume Text",
        };
      }

      // If we get here, log a warning for debugging
      console.warn('[MainContent] ⚠️ normalizeResumePayload received unexpected object shape:', Object.keys(input));
    }

    return { parseInput: input, storage: null, fileName: "Uploaded Resume" };
  }, []);

  const handleParseResume = useCallback(
    async (resumeInput, signal?: AbortSignal, onStage?: (stage: 'reading' | 'preparing') => void) => {
      const { parseInput, storage, fileName } = normalizeResumePayload(resumeInput);

      try {
        setFlowProgress(18);

        setFlowProgress(48);
        const parsed = await parseResume(parseInput, {
          signal,
          onStage,
          findSavedResume,
          guestPreview: isGuestMode,
          // Notify the user when the browser cannot extract enough selectable
          // text. parseResume fires this at most once per upload (not per retry
          // attempt), so a single calm hint replaces the old repeated toast.
          onOcrFallback: () => {
            pushToast(
              {
                type: 'info',
                title: t('toasts.ocrFallbackTitle', 'Scanned document detected'),
                description: isGuestMode
                  ? t(
                    'toasts.ocrFallbackGuestDesc',
                    'This file has little selectable text. Paste your resume text or upload a text-based PDF, or sign in to enable scanned-document reading.'
                  )
                  : t(
                    'toasts.ocrFallbackDesc',
                    'This file has little selectable text, so we\'re reading it with OCR — this can take a little longer.'
                  ),
              },
              { id: TOAST_IDS.upload }
            );
          },
        });
        if (getPrivateSessionRevision() !== sessionRevision || signal?.aborted) throw new DOMException('Upload cancelled', 'AbortError');
        setFlowProgress(88);
        const enriched =
          parsed
            ? {
              ...parsed,
              fileName: fileName || parsed.fileName || "Resume", // Ensure fileName is persisted
              storagePath: storage?.path,
              storageBucket: storage?.bucket,
              storageFileName: storage?.fileName,
              storageUserId: storage?.userId,
            }
            : parsed;
        const parsedResume = enriched?.data?.basics
          ? enriched.data
          : enriched?.basics
            ? enriched
            : null;
        let librarySaveFailure: string | null = null;
        if (parsedResume && typeof enriched?.plainText === 'string' && enriched.plainText.trim()) {
          try {
            const saved = await useResumeLibraryStore.getState().saveResume({
              parsedResume,
              plainText: enriched.plainText,
              sourceFileName: parseInput instanceof File ? enriched.fileName : undefined,
            });
            projectedResumeId.current = saved.id;
            preUploadSnapshotKey.current = null;
          } catch (libraryError) {
            librarySaveFailure = libraryError instanceof Error && libraryError.message
              ? libraryError.message : t('upload.library.saveFailed', 'Resume parsed, but could not be added to your device library.');
          }
        }
        if (getPrivateSessionRevision() !== sessionRevision || signal?.aborted) throw new DOMException("Session changed", "AbortError");
        if (librarySaveFailure) throw Object.assign(new Error(librarySaveFailure), { status: 507, code: 'resume/storage-failed' });
        setResumeData(enriched);
        setMatchAnalysis(null);
        setTruthCheckResult(null);
        clearStoredMatchAnalysis();
        if (typeof window !== "undefined") {
          privateStorage.removeItem(TRUTH_CHECK_STORAGE_KEY);
        }
        setJobDescription("");
        setOptimizations([]);
        setOptimizationData(null);
        setOptimizationKeywords({ add: [], remove: [], neutral: [] });
        useResumeStore.getState().setOptimizeRun(null);
        resetPipelineContext();
        emitHRSuperSaudEvent('resume.uploaded');
        setFlowProgress(100);
        scheduleTimeout(() => setFlowProgress(0), 800);
        return enriched;
      } catch (error) {
        setFlowProgress(0);
        if (signal?.aborted || error?.cancelled || error?.name === 'AbortError') throw error;
        if (isGuestMode) {
          const telemetry = getGuestPreviewLimitTelemetry(error);
          if (telemetry) {
            analytics.trackGuestPreviewLimitHit(telemetry);
          }
        }
        if (isAuthRequiredError(error)) {
          pushToast(
            {
              type: "warning",
              title: t("toasts.signInRequired"),
              description: t("toasts.signInRequiredDesc"),
            },
            { id: TOAST_IDS.upload }
          );
          throw error;
        }

        emitHRSuperSaudEvent('error.generic');
        pushToast(
          {
            type: "danger",
            title: t("toasts.parsingFailed"),
            description: (error?.message || "Please try again with a different file.") +
              " • Save your text before retrying.",
          },
          { id: TOAST_IDS.upload }
        );
        throw error;
      }
    },
    [isGuestMode, normalizeResumePayload, pushToast, resetPipelineContext, setJobDescription, t, sessionRevision]
  );

  const handleAnalyzeMatchAI = useCallback(
    async (jobDescriptionInput: string, options?: { freePreview?: boolean; importedCriteria?: ExtractedJobCriteria | null }) => {
      if (!resumeData?.plainText) {
        const error = new Error("Please upload or paste a resume first.");
        pushToast({
          type: "warning",
          title: t("toasts.resumeRequired"),
          description: t("toasts.resumeRequiredDesc"),
        });
        throw error;
      }

      const input: AssessmentInput = {
        resumeText: useResumeStore.getState().parsedResumeText || resumeData.plainText || '',
        jobDescription: jobDescriptionInput,
        language: i18n.language === 'ar' ? 'ar' : 'en',
        kind: 'match', rubricVersion: MATCH_RUBRIC_VERSION, isOptimized: false,
      };
      setJobDescription(input.jobDescription);
      // Ownership precedes asynchronous hashing; returning to A is a new request.
      const request: MatchRequest = { id: crypto.randomUUID(), input };
      matchRequest.current = request;
      const isCurrent = () => {
        const active = matchRequest.current;
        if (getPrivateSessionRevision() !== sessionRevision) return false;
        if (!active || active.id !== request.id || request.failed || !sameMatchInput(request.input, latestMatchInput.current)) return false;
        return !request.context || Boolean(active.context &&
          canAcceptAssessment(active.id, request.id, request.context, active.context));
      };
      const capturedOptions = options ? { ...options, importedCriteria: options.importedCriteria ? { ...options.importedCriteria } : null } : undefined;
      try {
        setIsAnalyzing(true);
        const context = await createAssessmentContext(input);
        if (!isCurrent()) return null;
        request.context = context;
        const remembered = matchAssessments.current.get(context.key);
        const stored = remembered ? { status: 'current' as const, assessment: remembered } : loadStoredMatchAssessment(context);
        // The store's score cache is intentionally partial. Only the complete
        // saved result can be displayed without a new request.
        const restored = stored?.status === 'current' && stored.assessment.jobSnapshot === input.jobDescription
          ? stored.assessment.result : null;
        // A preview still needs the charged run when a signed-in user confirms one.
        if (restored && (restored.origin === 'paid' || (capturedOptions?.freePreview && restored.origin === 'guest_preview'))) {
          if (!isCurrent()) return null;
          if (stored?.status === 'current') matchAssessments.current.set(context.key, stored.assessment);
          setHistoricalMatch(null);
          setMatchAnalysis(restored);
          useResumeStore.getState().setBaselineMatchScore(restored.score);
          useResumeStore.getState().setOptimizationMetrics({ beforeScore: restored.score, hasJobDescription: true });
          return { ...restored, reusedFromCache: true };
        }
        setFlowProgress(22);
        pushToast(
          {
            type: "info",
            title: t("toasts.aiAnalyzing"),
            description: t("toasts.aiAnalyzingDesc"),
          },
          { id: TOAST_IDS.match }
        );
        const submittedJob = input.jobDescription;
        resetPipelineContext();

        // Non-blocking metadata extraction from pasted job description. The
        // resolved value also feeds pipeline auto-save once the analysis lands.
        const importedCriteria = capturedOptions?.importedCriteria;
        const metadataPromise: Promise<ExtractedJobMetadata | null> = extractJobMetadata(submittedJob, input.language)
          .then((aiMetadata) => {
            if (!isCurrent()) return null;
            // Verbatim page criteria win over the AI's inference for the two
            // fields it's most prone to guess wrong on.
            const metadata: ExtractedJobMetadata | null = aiMetadata && importedCriteria
              ? {
                  ...aiMetadata,
                  seniority: importedCriteria.seniority ?? aiMetadata.seniority,
                  employmentType: importedCriteria.employmentType ?? aiMetadata.employmentType,
                }
              : aiMetadata;
            setExtractedMetadata(metadata ?? null);
            if (metadata?.companyName || metadata?.jobTitle || metadata?.location) {
              analytics.trackJobMetadataExtracted(metadata.confidence);
            } else {
              analytics.trackJobMetadataExtractionFailed('no_metadata_extracted');
            }
            return metadata ?? null;
          })
          .catch(() => {
            if (!isCurrent()) return null;
            setExtractedMetadata(null);
            analytics.trackJobMetadataExtractionFailed('request_failed');
            return null;
          });

        const response = await analyzeResumeWithAI(input.resumeText, submittedJob, input.language, capturedOptions);
        if (!isCurrent()) return null;
        // Tag provenance so a later export/save can tell a free guest-preview
        // result apart from a credit-charged one (see optimizationOrigin).
        const result: MatchResult = { ...response, origin: capturedOptions?.freePreview ? 'guest_preview' : 'paid' };
        setAiDebug(buildAiDebugSnapshot(result, "success"));
        setHistoricalMatch(null);
        setMatchAnalysis(result);

        // Persist the displayed result so it survives a page refresh (restored
        // by the matchAnalysis lazy initializer while the JD still matches).
        const assessment = { context, requestId: request.id, jobSnapshot: submittedJob,
          createdAt: new Date().toISOString(), result,
          ...(typeof response.debug?.model === 'string' ? { model: response.debug.model } : {}),
        };
        matchAssessments.current.set(context.key, assessment);
        saveMatchAssessment(assessment);
        void metadataPromise.then((metadata) =>
          autoSaveJobToPipeline(metadata, typeof result?.score === "number" ? result.score : null, submittedJob, isCurrent)
        );

        // Cache the match analysis score so OptimizeSection can read it
        // This fixes the issue where "BEFORE" score shows 55% instead of the actual match score
        if (result && typeof result.score === 'number') {
          const { setCachedAssessment, setOptimizationMetrics, setBaselineMatchScore } = useResumeStore.getState();
          // CRITICAL: Cache using the SAME text we used for analysis
          // This ensures cache key matches what we analyzed (original or optimized)
          setCachedAssessment(context, {
            score: result.score,
            matchedKeywords: result.matchedKeywords || result.topHits || [],
            missingKeywords: result.missingKeywords || [],
            suggestions: result.suggestions || [],
            reasoning: result.reasoning || '',
            // Explainability payload — persisted so the Optimize tab can rebuild
            // the "Why this score" panel from the original match after refresh.
            categoryScores: result.categoryScores ?? null,
            strategicRealityCheck: result.strategicRealityCheck ?? null,
          });

          // Always save match analysis score — line 500 already ensures we analyze
          // the ORIGINAL resume text regardless of showOptimized state.
          // Previous guards (!showOptimized) caused a bug where the match score (15%)
          // was never saved, letting the optimize API overwrite it with its own score (77%).
          setOptimizationMetrics({
            beforeScore: result.score,
            hasJobDescription: true,
            // Store match analysis categoryScores so ScoreBreakdown uses
            // authoritative scores instead of the optimize API's divergent ones.
            ...(result.categoryScores && { categoryScores: result.categoryScores }),
          });

          // Always update baseline score on each match analysis of the original resume.
          // The old guard (baselineMatchScore === null) prevented updates when the user
          // re-analyzed with a different job description.
          setBaselineMatchScore(result.score);
          emitHRSuperSaudEvent(result.score >= 70 ? 'match.high' : 'match.low', {
            score: result.score,
          });
        }

        pushToast(
          {
            type: "success",
            title: t("toasts.aiMatchComplete"),
            description: t("toasts.aiMatchCompleteDesc"),
          },
          { id: TOAST_IDS.match }
        );
        setFlowProgress(100);
        scheduleTimeout(() => { if (isCurrent()) setFlowProgress(0); }, 800);
        return result;
      } catch (error) {
        if (!isCurrent()) return null;
        request.failed = true;
        setExtractedMetadata(null);
        setAiDebug(buildAiDebugSnapshot(error, "error"));
        setFlowProgress(0);
        emitHRSuperSaudEvent('error.generic');
        pushToast(
          {
            type: "danger",
            title: t("toasts.aiMatchFailed"),
            description: error?.message || "Please try again in a moment.",
          },
          { id: TOAST_IDS.match }
        );
        throw error;
      } finally {
        if (matchRequest.current === request) setIsAnalyzing(false);
      }
    },
    [autoSaveJobToPipeline, i18n.language, pushToast, resetPipelineContext, resumeData, setJobDescription, t, sessionRevision]
  );

  const handleAnalyzeTruthCheck = useCallback(async () => {
    const requestedResumeKey = currentLibraryResumeKey();
    if (isGuestMode) {
      requireSignInForGuestAction();
      return null;
    }

    const { parsedResumeText } = useResumeStore.getState();
    const resumeTextToAnalyze: string = parsedResumeText || resumeData?.plainText || "";
    if (!resumeTextToAnalyze.trim()) {
      pushToast({
        type: "warning",
        title: t("toasts.resumeRequired"),
        description: t("toasts.resumeRequiredDesc"),
      });
      return null;
    }

    const resumeHash = getResumeFingerprint(resumeTextToAnalyze);
    const userHardStops = loadPersistentHardStops();
    const hardStopsHash = getHardStopsFingerprint(userHardStops);
    const truthCheckLanguage = getTruthCheckLanguage(i18n.language);
    const cached = loadCachedTruthCheck(resumeTextToAnalyze, userHardStops, truthCheckLanguage, true);
    if (cached) {
      setTruthCheckResult(cached);
      return cached;
    }

    try {
      setIsTruthChecking(true);
      pushToast(
        {
          type: "info",
          title: t("sections.truthCheck.toasts.running", "Running Truth Check"),
          description: t("sections.truthCheck.toasts.runningDesc", "Checking claims against your resume evidence."),
        },
        { id: TOAST_IDS.truthCheck }
      );

      const result = await analyzeResumeTruthCheck({
        resumeText: resumeTextToAnalyze,
        language: truthCheckLanguage,
        userHardStops,
      }) as ResumeTruthCheckResult;
      if (getPrivateSessionRevision() !== sessionRevision || requestedResumeKey !== currentLibraryResumeKey()) return null;

      setAiDebug(buildAiDebugSnapshot(result, "success"));
      setTruthCheckResult(result);
      if (typeof window !== "undefined") {
        privateStorage.setItem(TRUTH_CHECK_STORAGE_KEY, JSON.stringify({
          contractVersion: TRUTH_CHECK_CONTRACT_VERSION,
          resumeHash,
          resumeId: useResumeLibraryStore.getState().activeResumeId,
          resumeFingerprint: useResumeLibraryStore.getState().entries.find(entry => entry.id === useResumeLibraryStore.getState().activeResumeId)?.fingerprint,
          hardStopsHash,
          language: truthCheckLanguage,
          result,
          timestamp: new Date().toISOString(),
        }));
      }
      analytics.trackResumeTruthCheck({
        overallRisk: result.overallRisk,
        claimCount: result.claims.length,
        highSeverityCount: result.claims.filter((claim) => claim.severity === "high").length,
      });
      pushToast(
        {
          type: "success",
          title: t("sections.truthCheck.toasts.complete", "Truth Check ready"),
          description: t("sections.truthCheck.toasts.completeDesc", "Review the claims that may need clearer evidence."),
        },
        { id: TOAST_IDS.truthCheck }
      );
      return result;
    } catch (error) {
      if (getPrivateSessionRevision() !== sessionRevision || requestedResumeKey !== currentLibraryResumeKey()) return null;
      setAiDebug(buildAiDebugSnapshot(error, "error"));
      pushToast(
        {
          type: "danger",
          title: t("sections.truthCheck.toasts.failed", "Truth Check failed"),
          description: error instanceof Error ? error.message : t("sections.truthCheck.toasts.failedDesc", "Please try again in a moment."),
        },
        { id: TOAST_IDS.truthCheck }
      );
      throw error;
    } finally {
      if (getPrivateSessionRevision() === sessionRevision && requestedResumeKey === currentLibraryResumeKey()) setIsTruthChecking(false);
    }
  }, [i18n.language, isGuestMode, pushToast, requireSignInForGuestAction, resumeData?.plainText, t, sessionRevision]);

  // Internal: runs the real SSE optimize call with optional clarifications baked in
  const handleOptimizeActual = useCallback(
    async ({ request, mode, workHistory, userClarifications, userHardStops, freePreview, clarificationOutcome }: { request: OptimizeRequest; mode?: string; workHistory?: WorkEntry[]; userClarifications?: string; userHardStops?: string[]; freePreview?: boolean; clarificationOutcome?: ClarificationOutcome }) => {
      if (!isCurrentOptimize(request)) return null;
      const { resumeText, jobDescription, language } = request.input;
      if (!resumeText || !jobDescription) return null;
      const finishOptimize = request.finishAnalytics;
      const recovery = retryOptimizeArgs.current?.recovery;
      if (recovery) ({ workHistory, userClarifications, userHardStops } = recovery);
      try {
        setIsOptimizing(true);
        setFlowProgress(32);
        // Open a run record before the first await. If the page goes away mid-run this
        // is the only thing left saying a run was in flight.
        useResumeStore.getState().setOptimizeRun({
          status: 'running',
          resumeId: useResumeLibraryStore.getState().activeResumeId ?? undefined,
          resumeFingerprint: useResumeLibraryStore.getState().entries.find(entry => entry.id === useResumeLibraryStore.getState().activeResumeId)?.fingerprint,
          pageSessionId: PAGE_SESSION_ID,
          startedAt: new Date().toISOString(),
          finishedAt: null,
          phase: 'validating',
          error: null,
          // Cleared explicitly: setOptimizeRun merges over the previous record, so
          // without this a run that then FAILS leaves a 'failed' record still holding
          // the LAST run's cards — which the next mount would restore beside a
          // different job description.
          cards: [],
          data: null,
          keywords: { add: [], remove: [], neutral: [] },
          assessment: { context: request.context!, jobSnapshot: jobDescription, requestId: request.id,
            createdAt: new Date().toISOString(), result: null },
        });
        pushToast(
          {
            type: 'info',
            title: t('toasts.generatingOptimizations'),
            description: t('toasts.generatingOptimizationsDesc'),
          },
          { id: TOAST_IDS.optimize }
        );

        // Phase progress messages for SSE stream
        const phaseMessages: Record<string, string> = {
          validating: t('toasts.optimizeValidating', 'Validating your resume...'),
          detecting_vulnerabilities: t('toasts.optimizeVulnerabilities', 'Scanning career timeline...'),
          ai_processing: t('toasts.optimizeAI', 'AI is analyzing and rewriting bullets...'),
          building_response: t('toasts.optimizeBuildingResponse', 'Building optimization cards...'),
        };

        let result;
        try {
          // Try SSE streaming endpoint first
          result = await optimizeResumeStream(
            {
              resumeText,
              jobDesc: jobDescription,
              mode,
              preview: !isPremium,
              language,
              workHistory,
              userClarifications,
              userHardStops,
              freePreview,
                recoverOnly: Boolean(recovery),
            },
            // onStatus callback: update toast with real-time progress
            (phase) => {
              if (!isCurrentOptimize(request)) return;
              useResumeStore.getState().setOptimizeRun({ phase });
              const message = phaseMessages[phase];
              if (message) {
                pushToast(
                  {
                    type: 'info',
                    title: t('toasts.generatingOptimizations'),
                    description: message,
                  },
                  { id: TOAST_IDS.optimize }
                );
              }
            }
          );
        } catch (streamError: any) {
          if (!isCurrentOptimize(request)) return null;
          if (streamError.isBillingStateUnknown) {
            // Stream opened (2xx) then failed — credits may have been consumed on the server.
            // Do NOT fall back to legacy: that would trigger a second paid optimization request.
            // Force-refresh credit balance so the UI reflects what actually happened.
            refetchCredits().catch(() => { /* non-blocking */ });
            // Retain the actual transport/provider code and request trace.
            if (streamError.code !== 'OPTIMIZE_JOB_PENDING') streamError.message = `${t('credits.connectionInterrupted',
              'The connection was interrupted while optimization was running. Your credits may have already been used. Please refresh your balance before trying again.')} (${streamError.message})`;
            throw streamError;
          }
          // Only an unavailable route warrants a legacy request. Application
          // errors, authentication failures and timeouts must not silently rerun AI.
          if (recovery || ![404, 405].includes(streamError.status)) throw streamError;
          // Server explicitly rejected before processing (non-2xx, SSE error event) —
          // billing state is known-safe, fall back to legacy endpoint.
          console.warn('[optimize] SSE rejected before processing; using legacy endpoint');
          result = await optimizeResume(
            {
              resumeText,
              jobDesc: jobDescription,
              mode,
              preview: !isPremium,
              language,
              workHistory,
              userClarifications,
              userHardStops,
              freePreview,
            }
          );
        }
        if (!isCurrentOptimize(request)) return null;
        setAiDebug(buildAiDebugSnapshot(result, "success"));
        if (retryOptimizeArgs.current) delete retryOptimizeArgs.current.recovery;
        // Fired exactly once here, after the SSE-vs-legacy-fallback branch above
        // has already resolved to a single successful `result` — never inside
        // either branch — so a user-initiated run counts once regardless of
        // whether it succeeded via SSE or the legacy fallback. This is the
        // save-rate denominator for the job-variant Phase-2 gate
        // (docs/adr/ADR-job-specific-resume-builder.md).
        analytics.trackOptimizationCompleted();
        // Tag provenance on the store so export/pipeline-save can gate a free
        // guest-preview optimize result behind one charged re-run.
        useResumeStore.getState().setOptimizationOrigin(freePreview ? 'guest_preview' : 'paid');
        const clarificationScores = getOptimizationScorePair(result);
        if (clarificationOutcome && clarificationScores) {
          analytics.trackClarificationScoreDelta({
            outcome: clarificationOutcome,
            ...clarificationScores,
          });
        }

        // Build full cards array including projects and certifications
        const allCards = [...(result.cards ?? [])];

        // Add certificationRecommendations as display-only cards (if any)
        if (result.certificationRecommendations && Array.isArray(result.certificationRecommendations)) {
          result.certificationRecommendations.forEach((cert: { name?: string; issuer?: string; relevance?: string }, index: number) => {
            if (cert.name) {
              allCards.push({
                section: 'Certifications',
                issue: 'Recommended certification to strengthen your profile',
                suggestion: cert.relevance || 'This certification aligns with job requirements',
                exampleBefore: 'Recommended Certification',
                exampleAfter: `${cert.name || ''} (${cert.issuer || ''})`,
              });
            }
          });
        }

        setOptimizations(allCards);
        setOptimizationData(result.optimization ?? null);
        setOptimizationKeywords(result.keywords ?? { add: [], remove: [], neutral: [] });
        setOptimizeAssessmentCurrent(true);
        setOptimizeAssessmentKey(request.context!.key);

        // FIX: Also persist keywords to Zustand store so they survive page refresh
        if (result.keywords) {
          const suggestions: { keyword: string; category: 'add' | 'keep' | 'deemphasize' }[] = [];
          if (result.keywords.add) {
            result.keywords.add.forEach((kw: string) => suggestions.push({ keyword: kw, category: 'add' }));
          }
          if (result.keywords.neutral) {
            result.keywords.neutral.forEach((kw: string) => suggestions.push({ keyword: kw, category: 'keep' }));
          }
          if (result.keywords.remove) {
            result.keywords.remove.forEach((kw: string) => suggestions.push({ keyword: kw, category: 'deemphasize' }));
          }
          useResumeStore.getState().setKeywordSuggestions(suggestions);
        }

        // FIX: Store optimization metrics (gapAnalysis, matchScoring, categoryScores, positionSuggestion) in Zustand
        // These were previously discarded, causing gap analysis and optimized score to not appear
        const { setOptimizationMetrics } = useResumeStore.getState();
        if (result.matchScoring || result.gapAnalysis || result.categoryScores || result.positionSuggestion !== undefined) {
          setOptimizationMetrics({
            ...(result.matchScoring && {
              beforeScore: result.matchScoring.beforeScore,
              afterScore: result.matchScoring.afterScore
                ?? (result.matchScoring.beforeScore != null && (result.matchScoring.estimatedImprovement ?? result.matchScoring.improvement) != null
                  ? result.matchScoring.beforeScore + (result.matchScoring.estimatedImprovement ?? result.matchScoring.improvement)
                  : null),
              improvement: result.matchScoring.improvement
                ?? result.matchScoring.estimatedImprovement
                ?? null,
              jdKeywords: result.matchScoring.jdKeywords || [],
              matchedKeywords: result.matchScoring.matchedKeywords || [],
              reasoning: result.matchScoring.reasoning,
              hasJobDescription: true,
            }),
            ...(result.gapAnalysis && { gapAnalysis: result.gapAnalysis }),
            ...(result.categoryScores && { categoryScores: result.categoryScores }),
            // Position name suggestion: only store when AI says it's necessary, otherwise clear stale ones
            positionSuggestion: result.positionSuggestion?.is_necessary === true
              ? result.positionSuggestion
              : null,
          });
        }
        emitHRSuperSaudEvent('optimize.success', {
          score: result.matchScoring?.afterScore
            ?? (
              result.matchScoring?.beforeScore != null && (result.matchScoring?.estimatedImprovement ?? result.matchScoring?.improvement) != null
                ? result.matchScoring.beforeScore + (result.matchScoring.estimatedImprovement ?? result.matchScoring.improvement)
                : null
            ),
        });
        const omissions = result.evidenceInputOmissions;
        const hasOmissions = (omissions?.resumeCharacters ?? 0) !== 0 || (omissions?.clarificationCharacters ?? 0) !== 0;
        pushToast(
          {
            type: hasOmissions ? "warning" : result.source === "gemini" && result.cards?.length > 0 ? "success" : "warning",
            title: hasOmissions ? t('optimization.inputOmittedTitle', 'Some input was not analyzed') : t("toasts.optimizationReady"),
            description: hasOmissions
              ? t('optimization.inputOmitted', { defaultValue: 'Some supplied input was omitted before analysis: {{resume}} resume characters and {{clarifications}} answer characters. The suggestions did not evaluate that omitted text.', resume: omissions.resumeCharacters ?? 0, clarifications: omissions.clarificationCharacters ?? 0 })
              : result.source === "gemini" && result.cards?.length > 0
                ? "Review AI-crafted rewrites and keywords."
                : "No optimizations were generated. Please try again with more context.",
          },
          { id: TOAST_IDS.optimize }
        );

        if (!isPremium && !previewUsed) {
          persistPreviewUsage();
        }

        // Refresh the header balance after a run that actually spent credits.
        // refetchCredits() was previously called ONLY in the interrupted-stream
        // error branch, so a successful optimize left the balance showing the
        // pre-run number — which reads as "it didn't charge me". Every other AI
        // feature already refreshes here (see MatchSection / CoverLetterSection).
        if (!freePreview) {
          // The server already returned the exact post-run balance; use it rather
          // than racing its own deduction with a timed refetch. The refetch stays
          // as the fallback for responses that carry no number.
          const remaining = (result as { creditsRemaining?: number | null })?.creditsRemaining;
          if (typeof remaining === 'number') {
            applyCreditsRemaining(remaining);
          } else {
            scheduleTimeout(() => {
              if (isCurrentOptimize(request)) refetchCredits().catch(() => { /* non-blocking */ });
            }, 500);
          }
        }

        // Persist the cards themselves, not only the scores derived from them.
        useResumeStore.getState().setOptimizeRun({
          status: 'succeeded',
          finishedAt: new Date().toISOString(),
          error: null,
          cards: allCards,
          data: result,
          keywords: result.keywords ?? { add: [], remove: [], neutral: [] },
          assessment: { context: request.context!, jobSnapshot: jobDescription, requestId: request.id,
            createdAt: new Date().toISOString(), result },
        });

        setFlowProgress(100);
        scheduleTimeout(() => { if (isCurrentOptimize(request)) setFlowProgress(0); }, 900);
        finishOptimize();
        return result;
      } catch (error: any) {
        if (!isCurrentOptimize(request)) return null;
        if (error.isBillingStateUnknown && retryOptimizeArgs.current) {
          retryOptimizeArgs.current.recovery = { workHistory, userClarifications, userHardStops };
        } else if (error.jobFailed === true && error.isBillingStateUnknown === false && retryOptimizeArgs.current) {
          delete retryOptimizeArgs.current.recovery;
        }
        const pending = error.code === 'OPTIMIZE_JOB_PENDING';
        setOptimizationPending(pending);
        setOptimizationReference(typeof error.operationId === 'string' ? error.operationId : null);
        const noEdits = error.code === 'OPTIMIZE_NO_VERIFIED_EDITS';
        setNoVerifiedEdits(noEdits);
        const failureMessage = noEdits
          ? t('sections.optimize.failure.noEvidence', 'No suggested rewrite could be traced to your CV. Add a concrete example from your work before trying again. No credits were charged.')
          : pending
            ? t('sections.optimize.failure.waitForResults', 'Your optimization is still processing. Check for results with the same request.')
            : error.isBillingStateUnknown
              ? t('sections.optimize.failure.recover', 'We could not confirm the result. Retry to recover your existing request.')
              : t('sections.optimize.failure.tryAgain', 'The résumé could not be optimized. Try again.');
        setOptimizationFailure(failureMessage);
        useResumeStore.getState().setOptimizeRun({
          status: 'failed',
          finishedAt: new Date().toISOString(),
          error: error?.message ?? 'Optimization failed',
        });
        setAiDebug(buildAiDebugSnapshot(error, "error"));
        setFlowProgress(0);
        emitHRSuperSaudEvent('error.generic');

        // Error handling logic moved from invalid 2nd argument of optimizeResume
        const status = typeof error?.status === "number" ? error.status : null;
        const code = typeof error?.code === "string" && error.code.trim().length > 0 ? error.code : null;
        const details = [
          status ? `Status ${status}` : null,
          code ? `Code ${code}` : null,
        ].filter(Boolean);
        const descriptionParts = [failureMessage, ...details];

        pushToast(
          {
            type: pending || noEdits ? "info" : "danger",
            title: noEdits ? t("sections.optimize.failure.reviewEvidence", "Review your CV evidence") : pending ? t("sections.optimize.failure.pending", "Optimization is still processing") : t("toasts.optimizationFailed"),
            description: noEdits ? failureMessage : descriptionParts.filter(Boolean).join(" • "),
          },
          { id: TOAST_IDS.optimize }
        );

        if (!pending) {
          finishOptimize(noEdits ? 'no_verified_edits'
            : error.isBillingStateUnknown ? 'result_unconfirmed'
            : status === 401 || status === 403 ? 'auth_required'
            : status === 429 ? 'rate_limited'
            : status === 408 || status === 504 || code === 'OPTIMIZE_TIMEOUT' || code === 'AI_TIMEOUT' ? 'timeout'
            : 'optimize_failed');
        }
        throw error;
      } finally {
        request.inFlight = false;
        if (isCurrentOptimize(request)) setIsOptimizing(false);
      }
    },
    [applyCreditsRemaining, isCurrentOptimize, isPremium, persistPreviewUsage, previewUsed, pushToast, refetchCredits, t]
  );

  // Gate function: runs clarification step first, then delegates to handleOptimizeActual
  const handleOptimize = useCallback(
    async (mode, options?: { freePreview?: boolean }) => {
      if (!resumeData?.plainText || !jobDescription) {
        pushToast({
          type: "warning",
          title: "Add job context",
          description: "Run a match analysis before requesting optimizations.",
        });
        return null;
      }

      // Guard against double-clicks or re-entrant calls while already processing
      if (optimizeRequest.current?.inFlight || isOptimizing || isInterrogating || isCheckingClarifications) return null;
      setOptimizationFailure(null);
      setClarificationError(null);
      setOptimizationReference(null);
      retryOptimizeArgs.current = { ...retryOptimizeArgs.current, mode, freePreview: options?.freePreview };

      const input: AssessmentInput = { resumeText: resumeData.plainText, jobDescription,
        language: i18n.language === 'ar' ? 'ar' : 'en', kind: 'optimize',
        isOptimized: false, rubricVersion: OPTIMIZE_RUBRIC_VERSION };
      const request: OptimizeRequest = {
        id: crypto.randomUUID(),
        input,
        inFlight: true,
        finishAnalytics: startFunnelAttempt('optimize_finished', input.language),
      };
      optimizeRequest.current = request;
      latestOptimizeContext.current = null;
      try {
        request.context = await createAssessmentContext(input);
      } catch {
        request.inFlight = false;
        if (optimizeRequest.current === request) {
          optimizeRequest.current = null;
          pushToast({ type: 'danger', title: t('toasts.optimizationFailed'),
            description: t('toasts.contextUnavailable', 'Could not identify the current inputs. Please retry.') });
          request.finishAnalytics('optimize_failed');
        }
        return null;
      }
      if (optimizeRequest.current !== request || !sameMatchInput(input, latestOptimizeInput.current)) return null;
      latestOptimizeContext.current = request.context;

      /** Helper: build typed work-history from Zustand store */
      const buildWorkHistory = (): WorkEntry[] | undefined => {
        const storeWork = useResumeStore.getState().originalResume?.work;
        return storeWork?.reduce<WorkEntry[]>((acc, w) => {
          const entry = {
            name: w.name || '',
            position: w.position || '',
            startDate: w.startDate || '',
            endDate: w.endDate || '',
          };
          if (entry.name && entry.position) acc.push(entry);
          return acc;
        }, []) || undefined;
      };

      const workHistory = buildWorkHistory();
      const persistentHardStops = loadPersistentHardStops();
      const context = JSON.stringify([resumeData.plainText, jobDescription, i18n.language]);
      if (clarificationContext.current !== context) {
        clarificationHistory.current = [];
        clarificationContext.current = context;
        setClarificationRound(1);
        setClarificationDraft({});
      }

      // The clarification step is wrapped on its OWN, deliberately.
      //
      // It used to share one try/catch with the optimize call, so a failed
      // optimization was mistaken for a clarification error and the catch
      // immediately re-ran the whole paid optimization. When that retry failed too,
      // the rejection escaped handleOptimize into an un-awaited caller and landed as
      // an unhandled promise rejection (Sentry JAVASCRIPT-REACT-1C). Clarification is
      // free and non-fatal; optimize is neither. They no longer share a catch.
      //
      // E1: only call the clarification endpoint when deterministic evidence says
      // this is not already a known strong match without career vulnerabilities.
      if (completedClarificationContext.current !== context && shouldRequestClarifications(matchAnalysis?.score, workHistory) && clarificationHistory.current.length < 30) {
        try {
          // ---- Clarification Step (free, non-fatal) ----
          // Show a lightweight toast while we call the gap-analysis endpoint
          pushToast(
            {
              type: 'info',
              title: t('toasts.generatingOptimizations'),
              description: t('toasts.analyzingGaps', 'Analyzing resume gaps…'),
            },
            { id: TOAST_IDS.optimize }
          );

          const clarifyResult = await (async () => {
            setIsCheckingClarifications(true);
            try {
              return await generateClarifications({
                resumeText: input.resumeText,
                jobDesc: input.jobDescription,
                language: input.language,
                history: clarificationHistory.current,
                round: clarificationHistory.current.length ? Math.min(3, clarificationRound + 1) : 1,
              });
            } finally {
              if (isCurrentOptimize(request)) setIsCheckingClarifications(false);
            }
          })();
          if (!isCurrentOptimize(request)) return null;

          const unansweredQuestions = filterClarificationQuestionsByHardStops(
            clarifyResult.clarifications ?? [],
            persistentHardStops,
          );

          if (!clarifyResult.complete && unansweredQuestions.length > 0) {
            // Keep the caller pending until the modal continuation completes. The
            // OptimizeSection uses that completion boundary to consume a free
            // preview and verify only the cards that were actually generated.
            return new Promise((resolve) => {
              pendingOptimizeContinuation.current = { resolve };
              setClarificationQuestions(unansweredQuestions);
              setClarificationDraft({});
              setPendingOptimizeArgs({
                request,
                mode,
                workHistory,
                persistentHardStops,
                freePreview: options?.freePreview,
              });
              setIsInterrogating(true);
              setIsOptimizing(false);
              setFlowProgress(0);
            });
          }

          // No questions → fall through to the single optimize call below.
        } catch {
          if (!isCurrentOptimize(request)) return null;
          // Clarification is free and advisory. Losing it costs context, not the run.
          console.warn('[handleOptimize] Clarification unavailable; continuing optimization');
        }
      }

      // Exactly one optimize call, on every path through this function.
      // handleOptimizeActual has already surfaced any failure as the
      // "Optimization failed" toast before re-throwing, so returning null here is
      // what keeps the rejection from escaping into an un-awaited caller.
      try {
        completedClarificationContext.current = context;
        return await handleOptimizeActual({
          request,
          mode,
          workHistory,
          userClarifications: formatClarificationHistory(clarificationHistory.current).userClarifications,
          userHardStops: [...new Set([...persistentHardStops, ...(formatClarificationHistory(clarificationHistory.current).userHardStops ?? [])])].slice(0, 20),
          freePreview: options?.freePreview,
        });
      } catch {
        return null;
      }
    },
    [clarificationRound, handleOptimizeActual, i18n.language, isCheckingClarifications, isCurrentOptimize, isInterrogating, isOptimizing, jobDescription, matchAnalysis?.score, pushToast, resumeData, t]
  );

  // ---- Clarification modal handlers ----

  const handleClarificationSubmit = useCallback(async (answers: ClarificationAnswers, optimizeNow = false) => {
    if (clarificationBusy.current || !pendingOptimizeArgs || !isCurrentOptimize(pendingOptimizeArgs.request)) return;
    clarificationBusy.current = true;
    setClarificationError(null);
    const requestContext = clarificationContext.current;
    setIsRegenerating(true);
    setClarificationDraft(answers);
    clarificationHistory.current = appendClarificationHistory(clarificationHistory.current, clarificationQuestions, answers);
    const { persistentHardStops: newPersistentHardStops } = formatClarificationAnswers(
      clarificationQuestions,
      answers,
      t('clarificationModal.hardStopFallback', "I don't have this / I never do this"),
    );
    const {
      request,
      mode,
      workHistory,
      persistentHardStops = [],
      freePreview,
    } = pendingOptimizeArgs || {};
    const allHardStops = persistHardStops([...persistentHardStops, ...(newPersistentHardStops ?? [])]);
    const { userClarifications, userHardStops } = formatClarificationHistory(clarificationHistory.current);
    try {
      if (!optimizeNow && clarificationRound < 3 && clarificationHistory.current.length < 30) {
        const next = await generateClarifications({
          resumeText: resumeData?.plainText,
          jobDesc: jobDescription,
          language: i18n.language,
          history: clarificationHistory.current,
          round: clarificationRound + 1,
        });
        if (!isCurrentOptimize(request) || clarificationContext.current !== requestContext) return;
        if (next.unavailable) {
          setClarificationError(t('clarificationModal.followupFailed', 'Could not load follow-up questions. Your answers are saved; retry or optimize now.'));
          return;
        }
        const unanswered = filterClarificationQuestionsByHardStops(next.clarifications ?? [], allHardStops)
          .filter(question => !isRepeatedClarificationQuestion(question, clarificationHistory.current));
        if (!next.complete && unanswered.length) {
          setClarificationQuestions(unanswered);
          setClarificationRound(previous => previous + 1);
          setClarificationDraft({});
          return;
        }
      }
    } catch {
      if (!isCurrentOptimize(request)) return;
      setClarificationError(t('clarificationModal.followupFailed', 'Could not load follow-up questions. Your answers are saved; retry or optimize now.'));
      return;
    } finally {
      if (isCurrentOptimize(request)) setIsRegenerating(false);
      if (isCurrentOptimize(request)) clarificationBusy.current = false;
    }
    if (!isCurrentOptimize(request)) return;
    clarificationBusy.current = true;
    completedClarificationContext.current = requestContext;
    setIsInterrogating(false);
    const outcome = clarificationHistory.current.length ? 'answered' : 'skipped';
    analytics.trackClarificationOutcome({
      outcome,
      questionCount: clarificationQuestions.length,
      answeredCount: Object.keys(answers).length,
      hardStopCount: userHardStops?.length ?? 0,
    });
    try {
      const result = await handleOptimizeActual({
        request,
        mode,
        workHistory,
        userClarifications,
        userHardStops: [...new Set([...allHardStops, ...(userHardStops ?? [])])].slice(0, 20),
        freePreview,
        clarificationOutcome: outcome,
      });
      if (!isCurrentOptimize(request)) return;
      pendingOptimizeContinuation.current?.resolve(result);
      pendingOptimizeContinuation.current = null;
      setPendingOptimizeArgs(null);
      setClarificationQuestions([]);
    } catch {
      // A failed optimization is a terminal result, not another question round.
      if (isCurrentOptimize(request)) {
        pendingOptimizeContinuation.current?.resolve(null);
        pendingOptimizeContinuation.current = null;
        setPendingOptimizeArgs(null);
      }
    } finally {
      if (isCurrentOptimize(request)) clarificationBusy.current = false;
    }
  }, [clarificationQuestions, clarificationRound, handleOptimizeActual, isCurrentOptimize, pendingOptimizeArgs, resumeData?.plainText, jobDescription, i18n.language, t]);

  const handleClarificationSkip = useCallback(() => {
    if (clarificationBusy.current) return;
    if (pendingOptimizeArgs) pendingOptimizeArgs.request.inFlight = false;
    setIsInterrogating(false);
    analytics.trackClarificationOutcome({
      outcome: 'skipped',
      questionCount: clarificationQuestions.length,
      answeredCount: 0,
      hardStopCount: 0,
    });
    setPendingOptimizeArgs(null);
    setClarificationQuestions([]);
    pendingOptimizeContinuation.current?.resolve(null);
    pendingOptimizeContinuation.current = null;
  }, [clarificationQuestions.length, pendingOptimizeArgs]);

  /** Re-generate clarification questions (user pressed refresh icon) */
  const handleRegenerate = useCallback(async () => {
    const request = pendingOptimizeArgs?.request;
    if (!resumeData?.plainText || !jobDescription || !request ||
      !isCurrentOptimize(request) || clarificationBusy.current) return;
    clarificationBusy.current = true;
    const requestContext = clarificationContext.current;
    const notifyRegenerateFailure = () => pushToast({
      type: 'danger',
      title: t(
        'clarificationModal.regenerateFailed',
        'Could not generate new questions. Your current questions are still available.',
      ),
    });

    setIsRegenerating(true);
    try {
      const result = await generateClarifications({
        resumeText: resumeData.plainText,
        jobDesc: jobDescription,
        language: i18n.language,
        regenerate: true,
        history: clarificationHistory.current,
        round: clarificationRound,
      });
      if (!isCurrentOptimize(request) || clarificationContext.current !== requestContext) return;
      const refreshedQuestions = filterClarificationQuestionsByHardStops(
        result.clarifications ?? [],
        loadPersistentHardStops(),
      );
      if (refreshedQuestions.length > 0) {
        setClarificationQuestions(refreshedQuestions);
      } else {
        notifyRegenerateFailure();
      }
    } catch {
      if (isCurrentOptimize(request)) {
        console.warn('[MainContent] Clarification regeneration failed');
        notifyRegenerateFailure();
      }
    } finally {
      if (isCurrentOptimize(request)) setIsRegenerating(false);
      clarificationBusy.current = false;
    }
  }, [clarificationRound, i18n.language, isCurrentOptimize, jobDescription, pendingOptimizeArgs, pushToast, resumeData, t]);

  const handleMarkApplied = useCallback(async () => {
    if (isGuestMode) {
      requireSignInForGuestAction();
      return;
    }

    if (!activeJobApplicationId) return;
    try {
      const { data, error } = await updateJobApplication(activeJobApplicationId, { status: 'applied' });
      if (!error && data) {
        pushToast({
          type: 'success',
          title: t('pipeline.markAsApplied', 'Mark as Applied'),
          description: t('pipeline.applied', 'Applied'),
        });
        setActiveJobApplicationId(data.id);
      }
    } catch (e) {
      console.warn('[MainContent] handleMarkApplied error:', e);
    }
  }, [activeJobApplicationId, isGuestMode, pushToast, requireSignInForGuestAction, t]);

  const handleAttachExport = useCallback(async () => {
    if (isGuestMode) {
      requireSignInForGuestAction();
      return;
    }

    if (!activeJobApplicationId || !pendingAttachment) return;
    try {
      const { data, error } = await attachExportToJobApplication(
        activeJobApplicationId,
        pendingAttachment.filePath,
        pendingAttachment.fileName
      );
      if (!error && data) {
        pushToast({
          type: 'success',
          title: t('pipeline.exportAttached', 'Resume attached'),
          description: pendingAttachment.fileName,
        });
        setPendingAttachment(null);
        setExportedJobApplicationId(data.id);
        analytics.trackPipelineExportAttached();
      }
    } catch (e) {
      console.warn('[MainContent] handleAttachExport error:', e);
    }
  }, [activeJobApplicationId, isGuestMode, pendingAttachment, pushToast, requireSignInForGuestAction, t]);

  const handleCopy = useCallback(
    async (value) => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(value);
        }
        pushToast({
          type: "success",
          title: t("toasts.copiedToClipboard"),
          description: t("toasts.copiedToClipboardDesc"),
        });
      } catch (error) {
        pushToast({
          type: "danger",
          title: t("toasts.copyFailed"),
          description: error?.message || "Select the text manually to copy.",
        });
      }
    },
    [pushToast, t]
  );

  const handleUpgrade = useCallback(() => {
    pushToast({
      type: "info",
      title: t("toasts.unlockPremium"),
      description: t("toasts.unlockPremiumDesc"),
    });
  }, [pushToast, t]);

  // Memoized callback for InterviewSection to avoid re-renders
  const handleResumeDataUpdate = useCallback((updates) => {
    setResumeData(prev => ({ ...prev, ...updates }));
  }, []);

  const handleExportPdf = useCallback(
    async (variant, exportMethod = "supabase", confirmation = legacyExportConfirmation) => {
      if (!resumeData?.plainText) {
        pushToast({
          type: "warning",
          title: t("toasts.addResume"),
          description: t("toasts.addResumeDesc"),
        });
        return;
      }

      const normalizedVariant = variant === "ats-plain" ? "ats-plain" : "styled";

      try {
        if (isGuestMode && exportMethod === "supabase") {
          requireSignInForGuestAction();
          return;
        }

        if (getPrivateSessionRevision() !== sessionRevision) return;
        const state = useResumeStore.getState();
        if (state.optimizationOrigin === 'guest_preview' && state.optimizations.some(edit => edit.applied)) {
          handleTabChange('templates');
          return;
        }

        const missingBaseline = !state.originalResume && state.optimizations.some(edit => edit.applied);
        const snapshot = await createExportSnapshot(
          (state.originalResume ?? resumeData) as ResumeSchema,
          state.showOptimized && !!state.originalResume ? state.optimizations : [],
          { isSaudiNational: state.isSaudiNational },
        );
        const decision = reviewExport({ documentFingerprint: snapshot.documentFingerprint,
          includedEdits: snapshot.includedEdits, missingBaseline, legacyDocumentConfirmation: confirmation });
        if (decision.allowed === false) {
          if (decision.reason === 'legacy_review') {
            setPendingLegacyExport({ variant, exportMethod, documentFingerprint: decision.documentFingerprint,
              documentText: 'plainText' in snapshot.resume && typeof snapshot.resume.plainText === 'string'
                ? snapshot.resume.plainText : formatResumeToText(snapshot.resume) });
          } else {
            setExportReviewSectionIds(decision.sectionIds);
            setActiveTab('optimize');
            pushToast({ type: 'warning', title: t('sections.templates.export.reviewRequired',
              'Review the highlighted changes before downloading.') });
          }
          return;
        }
        setPendingLegacyExport(null);

        // Load export services on demand — keeps exportPdf + supabaseExport out of the entry chunk.
        const [{ exportResumeToPdf }, { exportToSupabase, isSupabaseExportAvailable }] = await Promise.all([
          import("../../services/exportPdf.js"),
          import("../../services/supabaseExport.js"),
        ]);

        // Get the HTML content from exportPdf (without triggering print)
        const htmlContent = await exportResumeToPdf({
          resumeDocument: snapshot.resume,
          variant: normalizedVariant,
          skipPrint: true, // Don't trigger print, just return HTML
        });

        if (getPrivateSessionRevision() !== sessionRevision) return;
        const canSaveToSupabase = exportMethod === "supabase" && isSupabaseExportAvailable() && Boolean(user);

        if (exportMethod === "supabase" && isSupabaseExportAvailable() && !user) {
          pushToast({
            type: "warning",
            title: t("toasts.signInRequired"),
            description: t("toasts.signInRequiredDesc"),
          });
        }

        // Check export method
        if (canSaveToSupabase) {
          // Export to Supabase Storage
          const result = await exportToSupabase({
            htmlContent,
            expectedSessionRevision: sessionRevision,
            fileName: "Resume_Optimized",
            metadata: {
              variant: normalizedVariant,
              hasJobDescription: Boolean(jobDescription),
              hasOptimizations: snapshot.includedEdits.length > 0,
            },
          });

          if (getPrivateSessionRevision() !== sessionRevision) return;
          pushToast({
            type: "success",
            title: t("toasts.savedToAccount"),
            description: t("toasts.resumeSavedSecurely", 'Your resume "{{fileName}}" has been saved securely.', { fileName: result.fileName }),
          });

          if (activeJobApplicationId && result.filePath && result.fileName) {
            setPendingAttachment({
              filePath: result.filePath,
              fileName: result.fileName,
            });
            setExportedJobApplicationId(activeJobApplicationId);
          }

          if (result.signedUrl) {
            const link = document.createElement('a');
            link.href = result.signedUrl;
            link.download = result.fileName || 'Resume_Optimized.html';
            link.rel = 'noopener noreferrer';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
          }
        } else {
          // Fallback to print dialog if Supabase is not available or user not signed in
          await exportResumeToPdf({
            resumeDocument: snapshot.resume,
            variant: normalizedVariant,
          });

          pushToast({
            type: "success",
            title: t("toasts.printDialogOpened"),
            description: t("toasts.printDialogOpenedDesc"),
          });
        }
      } catch (error) {
        if (getPrivateSessionRevision() !== sessionRevision || error?.cancelled) return;
        console.error("Export error:", error);
        emitHRSuperSaudEvent('error.generic');
        pushToast({
          type: "danger",
          title: t("toasts.exportFailed"),
          description: error?.message || "Unable to export resume. Please try again.",
        });
      }
    },
    [activeJobApplicationId, handleTabChange, isGuestMode, jobDescription, legacyExportConfirmation, pushToast, requireSignInForGuestAction, resumeData, user, t, sessionRevision]
  );

  const renderedToasts = useMemo(
    () =>
      toasts.map((toast) => (
        <Toast
          key={toast.id}
          title={toast.title}
          description={toast.description}
          type={toast.type}
          onDismiss={() => dismissToast(toast.id)}
        />
      )),
    [dismissToast, toasts]
  );

  const secondaryToolTabs = useMemo(
    () => getTabsConfig(t).filter((tab) => isFlagEnabled(tab) && SECONDARY_TAB_VALUES.has(tab.value)),
    [isFlagEnabled, t]
  );

  const renderClearAllAction = (showText: boolean) =>
    resumeData?.plainText ? (
      <button
        type="button"
        onClick={handleClearAllData}
        className="btn-danger-glass group col-start-2 row-start-1 flex min-h-11 min-w-11 flex-shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[10px] font-bold uppercase tracking-wider transition-[background-color,box-shadow,scale] duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/60 active:scale-[0.96] sm:min-w-0 sm:text-xs"
        title={t("workspace.clearAll")}
        aria-label={t("workspace.clearAll")}
      >
        <Trash2 className="w-3.5 h-3.5 transition-transform group-hover:scale-110" />
        <span className={showText ? undefined : "hidden sm:inline"}>{t("workspace.clearAll")}</span>
      </button>
    ) : undefined;

  const guestNotice = t(
    "workspace.guest.notice",
    "You're previewing Watheq. Sign in to save progress and use pipeline features."
  );

  const renderGuestProtectedPanel = (title: string) => (
    <GlassCard className="flex flex-col items-center justify-center gap-4 py-12 text-center">
      <LogIn className="h-10 w-10 text-emerald-600 dark:text-emerald-300" />
      <div className="space-y-2">
        <h3 className="text-lg font-bold text-gray-900 dark:text-white">{title}</h3>
        <p className="mx-auto max-w-md text-sm text-gray-600 dark:text-emerald-100/75">
          {guestProtectedActionDescription}
        </p>
      </div>
      <SignInDialog source="landing_get_started" onStart={() => analytics.trackGuestPreviewSigninStarted("guest_protected_action")}>
        <GlassButton variant="primary">
          <LogIn className="h-4 w-4 me-2" />
          {t("workspace.guest.signInCta", "Sign in to save progress")}
        </GlassButton>
      </SignInDialog>
    </GlassCard>
  );

  const renderMoreToolsPanel = () => (
    <GlassCard className="space-y-4">
      <div>
        <h3 className="text-lg font-bold text-gray-900 dark:text-white">
          {t("tabs.moreTools", "More tools")}
        </h3>
        <p className="mt-1 max-w-2xl text-sm text-gray-600 dark:text-emerald-100/75">
          {t(
            "workspace.moreTools.description",
            "Use these after the core resume workflow when you need deeper preparation or tracking."
          )}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {secondaryToolTabs.map((tool) => {
          const Icon = tool.icon;
          // Locked entries stay clickable on purpose: handleTabChange answers with
          // the reason, which is more use than a button that ignores the press.
          const locked = !hasResume && !RESUME_OPTIONAL_TAB_VALUES.has(tool.value);
          return (
            <button
              key={tool.value}
              type="button"
              data-testid={`more-tools-${tool.value}`}
              aria-disabled={locked}
              title={locked ? resumeGateReason : undefined}
              onClick={() => handleTabChange(tool.value)}
              className={`group flex items-center gap-3 rounded-xl border border-[color:var(--glass-border)] bg-[color:var(--surface-control)] p-4 text-start transition-colors hover:border-[color:var(--glass-border-strong)] hover:bg-[color:var(--surface-control-hover)] dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10 ${
                locked ? "opacity-75" : ""
              }`}
            >
              <span
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
                  locked
                    ? "bg-gray-500/10 text-gray-500 dark:text-white/50"
                    : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                }`}
              >
                {locked ? <Lock className="h-4 w-4" /> : <Icon className="h-5 w-5" />}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-bold text-gray-900 dark:text-white">
                  {tool.label}
                </span>
                <span className="mt-0.5 block text-xs text-gray-500 dark:text-emerald-100/70">
                  {locked
                    ? t("workspace.moreTools.needsResume", "Upload a resume first")
                    : t("workspace.moreTools.openTool", "Open tool")}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </GlassCard>
  );

  const workspace = (
    <ParallaxContainer enableLayers={false} className="pb-1">
      <div className="space-y-3 sm:space-y-3 text-gray-900 dark:text-surface-50">
        {isGuestMode && (
          <div className="rounded-xl border border-emerald-900/10 bg-emerald-50/50 px-4 py-3 dark:border-emerald-200/14 dark:bg-emerald-900/20">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm font-medium leading-5 text-gray-700 dark:text-emerald-100/82">
                {guestNotice}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
                <SignInDialog source="landing_get_started" onStart={() => analytics.trackGuestPreviewSigninStarted("guest_banner")}>
                  <GlassButton variant="primary" size="sm">
                    <LogIn className="h-4 w-4 me-2" />
                    {t("workspace.guest.signInCta", "Sign in to save progress")}
                  </GlassButton>
                </SignInDialog>
                <GlassButton variant="secondary" size="sm" onClick={exitGuestMode}>
                  {t("workspace.guest.backToLanding", "Back to landing")}
                </GlassButton>
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-2" data-workspace-chrome>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden" data-workspace-controls>
            {!isGuestMode && libraryEntries.length > 0 && (
              <div className="me-auto min-w-0 max-w-full flex-1 sm:max-w-sm">
                <ResumeSelector entries={libraryEntries} activeResumeId={activeResumeId} onActivate={activateLibraryResume} />
              </div>
            )}
            <GlassButton
              type="button"
              variant={activeNavValue === "more-tools" ? "primary" : "secondary"}
              size="sm"
              onClick={() => handleTabChange("more-tools")}
              className="hidden min-h-11 shrink-0 whitespace-nowrap md:inline-flex"
            >
              <MoreHorizontal className="h-4 w-4 me-1.5" />
              {t("tabs.moreTools", "More tools")}
            </GlassButton>
            {renderClearAllAction(false)}
          </div>
          <div className="w-full min-w-0" data-workspace-steps>
            <div className="md:hidden">
              <MobileWorkflowNav
                primarySteps={mobilePrimarySteps}
                secondarySteps={mobileSecondarySteps}
                activeValue={activeTab}
                onStepChange={handleTabChange}
                gateReason={mobileWorkflowGateReason}
              />
            </div>
            <div className="hidden md:block">
              <WorkflowStepper
                steps={workflowSteps}
                onStepClick={handleTabChange}
                className="min-w-0"
              />
            </div>
          </div>
        </div>

        {flowProgress > 0 && (
          <div className="rounded-lg border border-emerald-600/20 bg-emerald-500/5 px-3 py-2" role="progressbar" aria-label={t('toasts.generatingOptimizations')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(flowProgress)}>
            <div className="mb-1.5 flex justify-between gap-3 text-xs text-emerald-800 dark:text-emerald-200"><span>{t('toasts.generatingOptimizations')}</span><span>{Math.round(flowProgress)}%</span></div>
            <div className="h-1.5 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-900/40"><div className="h-full rounded-full bg-emerald-600 transition-[width] duration-300 motion-reduce:transition-none" style={{width:`${flowProgress}%`}} /></div>
          </div>
        )}

        <div className="workspace-panel relative min-h-[420px] p-4 transition-shadow duration-300 sm:min-h-[480px] sm:p-5 lg:p-6">
          {/* Parse-quality warning — shown on all tabs so the user always sees it */}
          {activeTab !== "resume" && <ParsingWarningsBanner className="mb-4" />}
          {activeTab === "resume" && (
            <>
              <UploadSection
                onParseResume={handleParseResume}
                onContinue={handleContinue}
                onPendingInputChange={setHasPendingResumeInput}
                onActivateResume={activateLibraryResume}
                parseNotificationsHandled={true}
                isGuestMode={isGuestMode}
                onBeforeParseResume={() => snapshotActiveResumeResults(true)}
                resumeDocument={resumeData}
                onToast={handleUploadToast}
                onClear={handleClearResume}
              />
              {/* Path-A inline intent capture — auto-shows after a successful parse,
                  skippable, never blocks upload. Stays mounted across role -> comp ->
                  location; only unmounts when the child resolves the prompt. */}
              {hasParsedResume && !intentPrompted && (
                <div className="mt-4">
                  <Suspense fallback={<SectionSkeleton />}>
                    <OnboardingChat
                      path="has_cv"
                      mode="inline"
                      onComplete={resolveIntentPrompt}
                      onDismiss={resolveIntentPrompt}
                    />
                  </Suspense>
                </div>
              )}
            </>
          )}
          {activeTab === "match" && flags.aiMatch && (
            <LazyErrorBoundary label="Match section">
              <Suspense fallback={<SectionSkeleton />}>
                <MatchSection
                  onAnalyzeMatchAI={handleAnalyzeMatchAI}
                  matchAnalysis={matchAnalysis}
                  isAnalyzing={isAnalyzing}
                  hasResume={Boolean(resumeData?.plainText)}
                  resumeText={matchResumeText}
                  onToast={pushToast}
                  onClear={handleClearMatch}
                  historicalMatch={historicalMatch}
                  onJobDescriptionChange={setJobDescription}
                  jobDescription={matchDescription}
                  resumeContextKey={activeResumeId ? `${activeResumeId}:${libraryEntries.find(entry => entry.id === activeResumeId)?.fingerprint ?? ''}` : undefined}
                  extractedMetadata={extractedMetadata}
                  onJobSaved={handleJobSavedToPipeline}
                  savedApplicationId={activeJobApplicationId}
                  savedApplication={activeJobApplication}
                  isGuestMode={isGuestMode}
                  onRequireSignIn={requireSignInForGuestAction}
                  protectedActionMessage={guestProtectedActionDescription}
                />
              </Suspense>
            </LazyErrorBoundary>
          )}
          {activeTab === "truth-check" && flags.truthCheck && (
            <LazyErrorBoundary label="Truth Check section">
              <Suspense fallback={<SectionSkeleton />}>
                <TruthCheckSection
                  resumeText={resumeData?.plainText || ""}
                  result={truthCheckResult}
                  isAnalyzing={isTruthChecking}
                  onAnalyze={handleAnalyzeTruthCheck}
                  onToast={pushToast}
                  isGuestMode={isGuestMode}
                  onRequireSignIn={requireSignInForGuestAction}
                  protectedActionMessage={guestProtectedActionDescription}
                  onContinue={() => handleTabChange("match")}
                />
              </Suspense>
            </LazyErrorBoundary>
          )}
          {activeTab === "vision2030" && flags.vision2030 && (
            <LazyErrorBoundary label="Vision 2030 section">
              <Suspense fallback={<SectionSkeleton />}>
                {isGuestMode
                  ? renderGuestProtectedPanel(t("tabs.vision2030", "Vision 2030"))
                  : (
                    <Vision2030Section
                      resumeText={resumeData?.plainText || ''}
                      onToast={pushToast}
                    />
                  )}
              </Suspense>
            </LazyErrorBoundary>
          )}
          {activeTab === "optimize" && flags.optimize && (
            <LazyErrorBoundary label="Optimize section">
              {optimizationFailure && (
                <div role={optimizationPending || noVerifiedEdits ? "status" : "alert"} aria-label={noVerifiedEdits ? t('sections.optimize.failure.reviewEvidence', 'Review your CV evidence') : optimizationPending ? t('sections.optimize.failure.pending', 'Optimization is still processing') : t('sections.optimize.failure.title', 'Optimization failed')} className={`mb-4 rounded-xl border p-4 ${noVerifiedEdits || optimizationPending ? 'border-line bg-surface text-ink' : 'border-red-500/30 bg-red-50 text-red-900 dark:bg-red-500/10 dark:text-red-100'}`}>
                  <p className="font-semibold">{noVerifiedEdits ? t('sections.optimize.failure.reviewEvidence', 'Review your CV evidence') : optimizationPending ? t('sections.optimize.failure.pending', 'Optimization is still processing') : t('sections.optimize.failure.title', 'Optimization failed')}</p>
                  <p className="mt-1 text-sm">{optimizationFailure}</p>
                  {noVerifiedEdits && <GlassButton variant="secondary" onClick={() => setActiveTab('resume')}>{t('sections.optimize.failure.openCv', 'Open my CV')}</GlassButton>}
                  {optimizationReference && <p className="mt-1 break-all text-sm">{t('sections.optimize.failure.reference', 'Support reference')}: {optimizationReference}</p>}
                  <GlassButton variant="secondary" className="mt-3" disabled={isOptimizing || isCheckingClarifications} onClick={() => {
                    const args = retryOptimizeArgs.current;
                    if (args) void handleOptimize(args.mode, { freePreview: args.freePreview });
                  }}>{optimizationPending ? t('sections.optimize.failure.retrieve', 'Check for results') : t('sections.optimize.failure.retry', 'Retry optimization')}</GlassButton>
                  {optimizationReference && <GlassButton variant="secondary" className="ms-2 mt-3" onClick={() => void navigator.clipboard?.writeText(optimizationReference).then(() => pushToast({ type: 'success', title: t('sections.optimize.failure.copied', 'Support reference copied') })).catch(() => { /* The visible reference remains selectable. */ })}>{t('sections.optimize.failure.copy', 'Copy support reference')}</GlassButton>}
                </div>
              )}
              <Suspense fallback={<SectionSkeleton />}>
                <OptimizeSection
                  isPremium={isPremium}
                  optimizations={optimizations}
                  keywords={optimizationKeywords}
                  isOptimizing={isOptimizing}
                  isCheckingQuestions={isCheckingClarifications}
                  onOptimize={handleOptimize}
                  jobDescription={jobDescription}
                  resumeText={resumeData?.plainText || ''}
                  assessmentCurrent={optimizeAssessmentCurrent}
                  assessmentKey={optimizeAssessmentKey ?? undefined}
                  onCopy={handleCopy}
                  previewUsed={previewUsed}
                  onUpgrade={handleUpgrade}
                  onExport={handleExportPdf}
                  onContinueToExport={() => handleTabChange("templates")}
                  canExport={Boolean(resumeData?.plainText)}
                  hasMatchAnalysis={Boolean(matchAnalysis && jobDescription)}
                  onClear={handleClearOptimizations}
                  activeJobApplicationId={activeJobApplicationId}
                  pendingAttachment={pendingAttachment}
                  onMarkApplied={handleMarkApplied}
                  onAttachExport={handleAttachExport}
                  hasExportedForActiveJob={exportedJobApplicationId === activeJobApplicationId}
                  isGuestMode={isGuestMode}
                  onRequireSignIn={requireSignInForGuestAction}
                  protectedActionMessage={guestProtectedActionDescription}
                  reviewSectionIds={exportReviewSectionIds}
                />
              </Suspense>
            </LazyErrorBoundary>
          )}

          {activeTab === "templates" && flags.templatesExport && (
            <LazyErrorBoundary label="Templates section">
              <Suspense fallback={<SectionSkeleton />}>
                <TemplateGallery
                  resumeData={resumeData}
                  optimizationData={optimizationData}
                  onRequirePaidReoptimize={() => handleOptimize('auto', { freePreview: false })}
                  onReviewSections={(sectionIds) => {
                    setExportReviewSectionIds(sectionIds);
                    setActiveTab('optimize');
                  }}
                />
              </Suspense>
            </LazyErrorBoundary>
          )}
          {activeTab === "more-tools" && renderMoreToolsPanel()}
          {activeTab === "interview" && flags.interview && (
            <LazyErrorBoundary label="Interview section">
              <Suspense fallback={<SectionSkeleton />}>
                {isGuestMode
                  ? renderGuestProtectedPanel(t("tabs.interview", "Interview"))
                  : (
                    <InterviewSection
                      jobDescription={jobDescription}
                      resumeText={resumeData?.plainText || ""}
                      matchAnalysis={matchAnalysis}
                      resumeData={resumeData}
                      onUpdate={handleResumeDataUpdate}
                    />
                  )}
              </Suspense>
            </LazyErrorBoundary>
          )}
          {activeTab === "bulk" && flags.bulkAnalysis && (
            <LazyErrorBoundary label="Bulk Analysis section">
              <Suspense fallback={<SectionSkeleton />}>
                {isGuestMode
                  ? renderGuestProtectedPanel(t("tabs.bulk", "Bulk"))
                  : (
                    <BulkAnalysisSection
                      jobDescription={jobDescription}
                    />
                  )}
              </Suspense>
            </LazyErrorBoundary>
          )}
          {activeTab === "cover-letter" && flags.coverLetter && (
            <LazyErrorBoundary label="Cover Letter section">
              <Suspense fallback={<SectionSkeleton />}>
                {isGuestMode
                  ? renderGuestProtectedPanel(t("tabs.coverLetter", "Cover Letter"))
                  : (
                    <CoverLetterSection
                      jobDescription={jobDescription}
                      resumeText={resumeData?.plainText || ""}
                      resumeData={resumeData}
                    />
                  )}
              </Suspense>
            </LazyErrorBoundary>
          )}
          {activeTab === "job-feed" && flags.jobFeed && (
            <LazyErrorBoundary label="Job feed section">
              <Suspense fallback={<SectionSkeleton />}>
                {isGuestMode
                  ? renderGuestProtectedPanel(t("tabs.jobFeed", "Job Feed"))
                  /* No resume, no hand-off: the feed fetches the posting's
                     description before calling this, so offering it would spend a
                     network round trip and an analytics event to arrive at
                     "Resume required". The feed hides the button when the prop is
                     absent. */
                  : <JobFeedSection onMatchPosting={hasResume ? handleFeedMatchPosting : undefined} onToast={pushToast} />}
              </Suspense>
            </LazyErrorBoundary>
          )}
          {activeTab === "pipeline" && flags.pipeline && (
            <LazyErrorBoundary label="Pipeline section">
              <Suspense fallback={<SectionSkeleton />}>
                {isGuestMode
                  ? renderGuestProtectedPanel(t("tabs.pipeline", "Pipeline"))
                  : <PipelineSection />}
              </Suspense>
            </LazyErrorBoundary>
          )}
        </div>

        {hasNextTab && (
          <div className="flex justify-center sm:justify-end mt-4">
            <GlassButton
              variant="secondary"
              type={activeTab === "resume" ? "submit" : "button"}
              form={activeTab === "resume" ? "resume-upload-form" : undefined}
              onClick={activeTab === "resume" ? undefined : handleContinue}
              disabled={!hasResume && !hasPendingResumeInput}
              title={!hasResume ? resumeGateReason : undefined}
              className="justify-center"
            >
              <ArrowRight className="w-4 h-4 me-2" />
              {t("workspace.continue")}
            </GlassButton>
          </div>
        )}

      </div>
    </ParallaxContainer>
  );

  if (!user && !isGuestMode) {
    if (loading) {
      return (
        <div className="relative isolate z-20 flex-1 flex flex-col w-full h-full">
          <ToastContainer>{renderedToasts}</ToastContainer>
          <div className="flex-1 flex items-center justify-center p-8">
            <SectionSkeleton />
          </div>
        </div>
      );
    }
    return (
      <div className="relative isolate z-20 flex-1 flex flex-col w-full h-full">
        <ToastContainer>{renderedToasts}</ToastContainer>
        <Suspense fallback={<SectionSkeleton />}>
          <LandingPage
            onGetStarted={handleLandingGetStarted}
            showSignIn
          />
        </Suspense>
      </div>
    );
  }

  return (
    <main
      data-app-main
      className="relative isolate z-20 min-h-screen pb-16 sm:pb-24 lg:pb-32"
    >
      <ToastContainer>{renderedToasts}</ToastContainer>
      <ViewTextModal
        isOpen={viewTextModalOpen}
        onClose={() => setViewTextModalOpen(false)}
        text={resumeData?.plainText || ""}
      />
      {pendingLegacyExport && (
        <div role="dialog" aria-modal="true" aria-label={t('sections.templates.export.legacyTitle', 'Review current document')}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4">
          <div className="max-w-md rounded-xl bg-white p-6 text-gray-900 shadow-xl dark:bg-gray-900 dark:text-white">
            <h2 className="text-lg font-semibold">{t('sections.templates.export.legacyTitle', 'Review current document')}</h2>
            <p className="mt-2 text-sm">{t('sections.templates.export.legacyBody',
              'The original resume is unavailable. Check the entire visible document before downloading.')}</p>
            <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border p-3 text-xs">{pendingLegacyExport.documentText}</pre>
            <div className="mt-5 flex gap-3">
              <button type="button" onClick={() => setPendingLegacyExport(null)} className="rounded-lg border px-4 py-2">
                {t('common.cancel', 'Cancel')}
              </button>
              <button type="button" onClick={() => {
                const confirmation = { documentFingerprint: pendingLegacyExport.documentFingerprint, confirmedAt: new Date().toISOString() };
                setLegacyExportConfirmation(confirmation);
                const { variant, exportMethod } = pendingLegacyExport;
                setPendingLegacyExport(null);
                void handleExportPdf(variant, exportMethod, confirmation);
              }} className="rounded-lg bg-emerald-600 px-4 py-2 text-white">
                {t('sections.templates.export.legacyConfirm', 'I reviewed this document')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clarification Modal — pre-optimization gap interrogation (lazy: optimize flow only) */}
      {isInterrogating && (
        <Suspense fallback={null}>
          <ClarificationModal
            questions={clarificationQuestions}
            isOpen={isInterrogating}
            isRegenerating={isRegenerating}
            error={clarificationError}
            round={clarificationRound}
            initialAnswers={clarificationDraft}
            onOptimizeNow={answers => { void handleClarificationSubmit(answers, true); }}
            onSubmit={handleClarificationSubmit}
            onSkip={handleClarificationSkip}
            onRegenerate={handleRegenerate}
          />
        </Suspense>
      )}

      {/* Delete All Data Confirmation Modal */}
      {deleteConfirmPresence.shouldRender && (
        <div
          className={cn(
            "fixed inset-0 z-[100] flex items-center justify-center p-4",
            deleteConfirmPresence.isExiting && "pointer-events-none"
          )}
          aria-hidden={deleteConfirmPresence.isExiting || undefined}
          inert={deleteConfirmPresence.isExiting}
        >
          <div
            className={cn(
              "absolute inset-0 bg-gray-950/60 backdrop-blur-xl duration-200 dark:bg-black/75",
              deleteConfirmPresence.isExiting ? "animate-out fade-out ease-out" : "animate-in fade-in"
            )}
            onClick={() => setShowDeleteConfirm(false)}
            aria-hidden="true"
          />
          <div
            className={cn(
              "relative w-full max-w-md overflow-hidden rounded-2xl border border-[color:var(--glass-border)] bg-[color:var(--surface-glass-elevated)] shadow-2xl shadow-emerald-950/10 backdrop-blur-xl duration-200 ease-out dark:border-white/10 dark:bg-[#071f1a] dark:shadow-black/60",
              deleteConfirmPresence.isExiting
                ? "animate-out fade-out zoom-out-95"
                : "animate-in fade-in zoom-in-95"
            )}
          >
            <div className="flex items-center gap-3 border-b border-[color:var(--glass-border)] p-5 dark:border-white/10">
              <div className="shrink-0 rounded-xl border border-red-500/15 bg-red-500/10 p-2.5 text-red-600 dark:border-red-400/20 dark:text-red-300">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <h3 className="text-lg font-bold text-gray-950 dark:text-white">
                {t("workspace.deleteAllConfirm.title", "Delete All Data?")}
              </h3>
            </div>
            <div className="p-5 sm:p-6">
              <p className="mb-6 leading-relaxed text-gray-700 dark:text-white/70">
                {t(
                  "workspace.deleteAllConfirm.description",
                  "This will permanently delete your uploaded resume, optimizations, and all saved progress. This action cannot be undone."
                )}
              </p>
              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(false)}
                  className="min-h-11 rounded-xl border border-[color:var(--glass-border)] bg-[color:var(--surface-control)] px-4 py-2.5 font-semibold text-gray-800 shadow-sm transition-[background-color,box-shadow,scale] duration-150 ease-out hover:bg-[color:var(--surface-control-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 active:scale-[0.96] dark:border-white/15 dark:text-white/85"
                >
                  {t("common.cancel", "Cancel")}
                </button>
                <button
                  type="button"
                  onClick={confirmDeleteAllData}
                  className="btn-danger-glass inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2.5 font-semibold shadow-sm transition-[background-color,box-shadow,scale] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/60 active:scale-[0.96]"
                >
                  <Trash2 className="w-4 h-4" />
                  {t("workspace.deleteAllConfirm.confirm", "Delete All")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <div className={`${containerClass} space-y-4 px-4 pb-4 pt-2 text-gray-900 sm:space-y-10 sm:px-6 sm:pb-6 lg:space-y-12 lg:px-8 lg:pb-8 dark:text-surface-50`}>
        <div>
          {loading ? (
            <div className="space-y-6">
              <div className="h-8 w-40 rounded-full bg-emerald-900/10 dark:bg-white/10" />
              <div className="h-96 w-full overflow-hidden rounded-[var(--radius-card)] bg-white/80 dark:bg-black/35">
                <div className="h-full w-1/2 animate-shimmer bg-gradient-to-r from-transparent via-surface-50/40 to-transparent" />
              </div>
            </div>
          ) : (
            workspace
          )}
        </div>
        {isDev && aiDebug && (
          <section className="text-xs text-ink-500 dark:text-surface-50/70">
            <div className="rounded-2xl border border-gray-200 dark:border-white/10 bg-gray-100 dark:bg-white/5 backdrop-blur-md shadow-xl p-4 sm:p-5">
              <p className="font-semibold uppercase tracking-[0.24em] text-emerald-500">AI Debug</p>
              <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-7">
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.24em] text-ink-500/70 dark:text-surface-50/60">Status</dt>
                  <dd className="mt-1 font-medium text-ink-700 dark:text-surface-50">{aiDebug.status}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.24em] text-ink-500/70 dark:text-surface-50/60">Model</dt>
                  <dd className="mt-1 font-medium text-ink-700 dark:text-surface-50">{aiDebug.model ?? "–"}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.24em] text-ink-500/70 dark:text-surface-50/60">
                    Temperature
                  </dt>
                  <dd className="mt-1 font-medium text-ink-700 dark:text-surface-50">
                    {typeof aiDebug.temperature === "number"
                      ? Number.isInteger(aiDebug.temperature)
                        ? aiDebug.temperature
                        : aiDebug.temperature.toFixed(2)
                      : aiDebug.temperature ?? "–"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.24em] text-ink-500/70 dark:text-surface-50/60">Tokens</dt>
                  <dd className="mt-1 font-medium text-ink-700 dark:text-surface-50">
                    {aiDebug.tokens ?? "–"}
                    {aiDebug.maxOutputTokens ? ` / ${aiDebug.maxOutputTokens}` : ""}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.24em] text-ink-500/70 dark:text-surface-50/60">Latency</dt>
                  <dd className="mt-1 font-medium text-ink-700 dark:text-surface-50">
                    {aiDebug.latencyMs ? `${Math.round(aiDebug.latencyMs)} ms` : "–"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.24em] text-ink-500/70 dark:text-surface-50/60">Status Code</dt>
                  <dd className="mt-1 font-medium text-ink-700 dark:text-surface-50">{aiDebug.statusCode ?? "–"}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[0.24em] text-ink-500/70 dark:text-surface-50/60">Error Code</dt>
                  <dd className="mt-1 font-medium text-ink-700 dark:text-surface-50">{aiDebug.errorCode ?? "–"}</dd>
                </div>
              </dl>
              {aiDebug.errorDetail && (
                <p className="mt-3 break-words text-[10px] text-ink-500/80 dark:text-surface-50/60">
                  Error: {aiDebug.errorDetail}
                </p>
              )}
              {aiDebug.requestId && (
                <p className="mt-3 break-words text-[10px] text-ink-400/80 dark:text-surface-50/50">
                  Request ID: {aiDebug.requestId}
                </p>
              )}
            </div>
          </section>
        )}
      </div>

    </main>
  );
}





