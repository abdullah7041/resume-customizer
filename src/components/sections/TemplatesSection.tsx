import * as Sentry from '@sentry/react';
import { getTemplateConfig } from '@/components/templates/registry';
import { startFunnelAttempt } from '@/services/productAnalytics';
import { getPrivateSessionRevision } from '@/lib/auth/privateSession';
// src/components/sections/TemplatesSection.tsx
/**
 * PDF GENERATION DIAGNOSTIC AUDIT
 * ===============================
 * Files importing html2canvas, html2canvas-pro, html-to-image, or jspdf:
 * - src/components/ui/ShareScoreCard.tsx
 * - src/components/sections/TemplatesSection.tsx
 * - src/components/sections/BulkAnalysisSection.tsx
 * 
 * Target PDF generation trigger:
 * - `handleDownloadPdf` in `TemplatesSection.tsx`
 * 
 * Intelligent Pagination Engine behavior:
 * - Mutates DOM elements to identify text blocks and section containers that cross the threshold of A4 pages (1122.5px slices).
 * - Applies a computed `marginTop` pushing the truncated elements entirely onto the next PDF page. Needs `wrapperRect` calculation against exact UI scale. 
 *
 * `netlify/functions/generate-pdf` input shape:
 * - Takes `{ html, templateId }`. Historically, this fell short because it lacked pagination modifications.
 */
// Resume template gallery with floating overlay template selector

import { useId, useState, useMemo, useLayoutEffect, useEffect, useRef, useCallback, lazy, Suspense, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { saveAs } from "file-saver";
import { Download, Check, Sparkles, AlertCircle, Edit3, ZoomIn, ZoomOut, RotateCcw, GripHorizontal, FileText, ArrowLeftRight, SlidersHorizontal } from "lucide-react";
import { resumeTemplates, TEMPLATE_CATEGORIES } from "../../lib/data/resumeTemplates";
import { useResumeStore } from "../../lib/stores/resumeStore";
import { analytics } from "../../services/analytics";
import { requestValueMomentFeedbackPrompt } from "../Feedback/FeedbackPromptController";

import TemplateRenderer from "../templates/TemplateRenderer";
import { GlassButton } from "../ui/GlassButton";
import { GlassCard } from "../ui/GlassCard";
import { ConfirmActionModal } from "../Credits/ConfirmActionModal";
import { LoadingMessages } from "../LoadingMessages";
import { ManualDataEditor } from "../ui/ManualDataEditor";
import { FormattingPanel } from "../ui/FormattingPanel";
import { PageBreakOverlay, A4_PAGE_HEIGHT_PX } from "../ui/PageBreakIndicator";
import { useResumeLanguage } from "../../hooks/useResumeLanguage";
import { directionFromLanguage } from "../../lib/utils/resumeDirection";
import { createExportSnapshot, reviewExport } from '@/lib/optimize/exportPreflight';
import { pdfOutcome, reportUserOutcome, type UserOutcome } from '@/lib/utils/userOutcome';
import { checkPdfBlob, expectedPdfText } from '@/lib/utils/pdfTextCheck';
import { captureStyledPdfSnapshot, cloneVisiblePdfPreview } from '@/lib/utils/textPdfSnapshot';
import { containsArabic } from '@/lib/utils/arabicTextUtils';
import type { TextPdfBlock, StyledPdfStyle } from '@/types/text-pdf';
import { Dialog, DialogTrigger, DialogContent, DialogTitle, DialogDescription, DialogClose } from '@/components/ui/shadcn/dialog';

const ResumeDiffView = lazy(() => import("./ResumeDiffView"));

const DRAG_HANDLE_KEYBOARD_STEP_PX = 12;
const RECOVERY_BUTTON_CLASS = 'rounded-md border border-line bg-surface px-3 py-2 text-ink hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50';
const storeExportInputs = () => {
  const state = useResumeStore.getState();
  return JSON.stringify([state.originalResume, state.optimizations, state.showOptimized, state.isSaudiNational,
    state.displayOptions, state.optimizationMetrics?.jdKeywords, state.optimizationOrigin]);
};

import { cn } from "../../lib/utils/cn";
import type { ResumeSchema } from "../../types/resume";
import type { TemplateId } from "../../types/templates";

// Fallback sample data - ONLY used when no resume is uploaded
const SAMPLE_RESUME: Partial<ResumeSchema> = {
  basics: {
    name: 'Your Name',
    label: 'Your Job Title',
    email: 'email@example.com',
    phone: '+966 5X XXX XXXX',
    summary: 'Upload your resume to see your professional summary here.',
    location: {
      city: 'Riyadh',
      countryCode: 'SA',
      region: 'Riyadh Province',
    },
    profiles: [],
  },
  work: [
    {
      name: 'Company Name',
      position: 'Job Title',
      startDate: '2020',
      endDate: '',
      summary: '',
      highlights: ['Upload your resume to see your experience here.'],
    },
  ],
  education: [
    {
      institution: 'University Name',
      area: 'Field of Study',
      studyType: 'Degree Name',
      startDate: '2016',
      endDate: '2020',
    },
  ],
  skills: [
    { name: 'Skills', keywords: ['Skill 1', 'Skill 2', 'Skill 3'] },
  ],
  languages: [{ language: 'English', fluency: 'Fluent' }],
};

/**
 * Generate a smart filename from resume data
 * Format: Name_Position.ext (e.g., Abdullah_Bin_Ahmed_Full-Stack.pdf)
 * Falls back to resume-template-date.ext
 */
function getSmartFilename(resume: Partial<ResumeSchema> | null, templateId: string, ext: string): string {
  if (!resume?.basics?.name) {
    const date = new Date().toISOString().split('T')[0];
    return `resume-${templateId}-${date}.${ext}`;
  }

  const name = resume.basics.name
    .trim()
    .replace(/[^a-zA-Z0-9\u0600-\u06FF\s-]/g, '') // Keep alphanumeric, Arabic, spaces, hyphens
    .replace(/\s+/g, '_');

  let position = '';
  if (resume.basics.label) {
    // Take first segment before comma or slash
    position = resume.basics.label
      .split(/[,/]/)[0]
      .trim()
      .replace(/[^a-zA-Z0-9\u0600-\u06FF\s-]/g, '')
      .replace(/\s+/g, '-');
  }

  return position ? `${name}_${position}.${ext}` : `${name}_Resume.${ext}`;
}

const summarizeErrorForConsole = (error: unknown) => ({
  name: error instanceof Error ? error.name : 'Error',
  message: error instanceof Error ? error.message : String(error),
});

const forceLightThemeForPdf = (root: HTMLElement) => {
  const elements = [root, ...Array.from(root.querySelectorAll<HTMLElement>('[class]'))];
  for (const element of elements) {
    const classValue = element.getAttribute('class');
    if (!classValue) continue;
    const lightClasses = classValue
      .split(/\s+/)
      .filter(Boolean)
      .filter((token) => token !== 'dark' && !token.startsWith('dark:') && !token.includes(':dark:'));
    element.setAttribute('class', Array.from(new Set([...lightClasses, 'light'])).join(' '));
  }

  root.classList.remove('dark');
  root.classList.add('light');
  root.setAttribute('data-theme', 'light');
  root.setAttribute('data-pdf-theme', 'light');
  root.style.colorScheme = 'light';
  root.style.backgroundColor = '#ffffff';
  root.style.color = '#111827';
};

// html-to-image's createImage() awaits a requestAnimationFrame callback that
// browsers suspend indefinitely once the tab is backgrounded/hidden — with
// no rejection of its own, that would otherwise hang "Generating..." forever.
/**
 * How long to wait on the server renderer before falling back.
 *
 * The fetch had no timeout at all, so a request the Netlify gateway was quietly
 * killing left the user staring at a spinner for the full gateway window, and only
 * THEN started a raster fallback that could take another 20s. Bounded slightly above
 * the server's own ~26s budget so a server that is going to answer still wins.
 */
const SERVER_PDF_TIMEOUT_MS = 30_000;

const CLIENT_FALLBACK_TIMEOUT_MS = 20_000;

const waitForPdfCaptureLayout = async (root: HTMLElement): Promise<void> => {
  const fontsReady = document.fonts?.ready;
  if (fontsReady) {
    await fontsReady.catch(() => undefined);
  }

  await Promise.all(Array.from(root.querySelectorAll('img')).map(async (image) => {
    if (typeof image.decode === 'function') {
      await image.decode().catch(() => undefined);
    }
  }));

  if (typeof window.requestAnimationFrame !== 'function') return;
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
  });
};

/**
 * The client-side raster fallback (html-to-image + jsPDF) has historically
 * produced a blank canvas for an off-screen-positioned clone on some
 * browsers/timing without ever throwing — the download "succeeds" with a
 * white page and no visible error. Sample a coarse grid of pixels and treat
 * the canvas as blank when every sampled pixel is background-colored or
 * transparent, so the caller can surface a real error instead of shipping
 * an empty PDF.
 */
const isCanvasBlank = (canvas: HTMLCanvasElement): boolean => {
  if (canvas.width === 0 || canvas.height === 0) return true;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false; // can't verify — don't block a possibly-valid export
    const gridSize = 24;
    const stepX = Math.max(1, Math.floor(canvas.width / gridSize));
    const stepY = Math.max(1, Math.floor(canvas.height / gridSize));
    for (let y = 0; y < canvas.height; y += stepY) {
      const row = ctx.getImageData(0, y, canvas.width, 1).data;
      for (let x = 0; x < canvas.width; x += stepX) {
        const i = x * 4;
        const isOpaque = row[i + 3] > 10;
        const isNonWhite = row[i] < 250 || row[i + 1] < 250 || row[i + 2] < 250;
        if (isOpaque && isNonWhite) return false;
      }
    }
    return true;
  } catch {
    return false; // tainted canvas — can't verify, don't block export
  }
};



interface TemplateGalleryProps {
  resumeData?: ResumeSchema | null;
  optimizationData?: unknown;
  onSelectTemplate?: (template: typeof resumeTemplates[0]) => void;
  /**
   * Runs one credit-charged optimize over the current job/resume before a
   * guest-preview-origin export/save can proceed (see optimizationOrigin).
   * Resolves with a truthy result on success; MainContent supplies this as
   * `() => handleOptimize('auto', { freePreview: false })`.
   */
  onRequirePaidReoptimize?: () => Promise<unknown>;
  onReviewSections?: (sectionIds: string[]) => void;
}

export default function TemplateGallery({ resumeData: propResumeData, optimizationData, onSelectTemplate, onRequirePaidReoptimize, onReviewSections }: TemplateGalleryProps) {
  const { t, i18n } = useTranslation();
  const templateName = (id: string) => {
    const config = getTemplateConfig(id as TemplateId);
    return i18n.language.startsWith('ar') ? config.nameAr : config.name;
  };
  const [selectedTemplate, setSelectedTemplate] = useState(() =>
    resumeTemplates.find(template => template.id === useResumeStore.getState().selectedTemplate) ?? resumeTemplates[0]);
  const [isDownloading, setIsDownloading] = useState(false);
  const [isDownloadingDocx, setIsDownloadingDocx] = useState(false);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [isCompareOpen, setIsCompareOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [pdfRecovery, setPdfRecovery] = useState<{ id: number; resume: ResumeSchema; preview: HTMLElement; blocks: TextPdfBlock[]; presentation: StyledPdfStyle[]; templateId: TemplateId; direction: 'ltr' | 'rtl'; marginTop?: number; marginBottom?: number; marginSide?: number; keywords: string[]; boldKeywords: boolean; blob?: Blob } | null>(null);
  const [textPdfReview, setTextPdfReview] = useState<NonNullable<typeof pdfRecovery> | null>(null);
  const textReviewGenerationRef = useRef(0);
  const [pdfStatus, setPdfStatus] = useState<string | null>(null);
  const sessionRevision = useRef(getPrivateSessionRevision()).current;
  const exportAttemptIdRef = useRef(0);
  const renderedInputsRef = useRef('');
  const capturedInputsRef = useRef<{ rendered: string; store: string } | null>(null);
  const isCurrentExport = (id: number) => getPrivateSessionRevision() === sessionRevision && exportAttemptIdRef.current === id && (!capturedInputsRef.current ||
    (capturedInputsRef.current.rendered === renderedInputsRef.current && capturedInputsRef.current.store === storeExportInputs()));
  const beginExport = () => {
    const id = ++exportAttemptIdRef.current;
    capturedInputsRef.current = null;
    textReviewGenerationRef.current += 1;
    setTextPdfReview(null);
    setPdfRecovery(null);
    setPdfStatus(null);
    setPendingLegacyReview(null);
    setPendingExportAction(null);
    setReadyExportAction(null);
    setIsReoptimizing(false);
    setIsDownloading(false);
    setIsDownloadingDocx(false);
    return id;
  };
  useEffect(() => () => { exportAttemptIdRef.current += 1; }, []);
  const [scale, setScale] = useState(1);
  const [isManuallyZoomed, setIsManuallyZoomed] = useState(false);
  const [showAdvancedFormatting, setShowAdvancedFormatting] = useState(false);

  // Guest-preview export/save gate — see optimizationOrigin.
  const [pendingExportAction, setPendingExportAction] = useState<'pdf' | 'docx' | null>(null);
  const [readyExportAction, setReadyExportAction] = useState<'pdf' | 'docx' | null>(null);
  const [isReoptimizing, setIsReoptimizing] = useState(false);
  const [legacyConfirmation, setLegacyConfirmation] = useState<{ documentFingerprint: string; confirmedAt: string } | undefined>();
  const [pendingLegacyReview, setPendingLegacyReview] = useState<{ action: 'pdf' | 'docx'; documentFingerprint: string } | null>(null);

  // Draggable template bar state
  const [barPosition, setBarPosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; initialX: number; initialY: number } | null>(null);

  // Get resume data from store - subscribe to all relevant state for reactivity
  const storeOriginalResume = useResumeStore((state) => state.originalResume);
  const optimizations = useResumeStore((state) => state.optimizations);
  const showOptimized = useResumeStore((state) => state.showOptimized);
  const optimizationOrigin = useResumeStore((state) => state.optimizationOrigin);
  const isSaudiNational = useResumeStore((state) => state.isSaudiNational);
  const optimizationMetrics = useResumeStore((state) => state.optimizationMetrics);
  // isSaudiNational is used by getActiveResume internally
  const getActiveResume = useResumeStore((state) => state.getActiveResume);
  const setStoreTemplate = useResumeStore((state) => state.setSelectedTemplate);
  const displayOptions = useResumeStore((state) => state.displayOptions);

  // Detect resume content language
  const contentLanguage = useResumeLanguage();
  const contentDirection = directionFromLanguage(contentLanguage);

  // Determine if store has applied optimizations - THIS TAKES PRIORITY
  const hasAppliedOptimizations = optimizations.some(o => o.applied);
  // Guest carryover guard: the applied optimizations came from a free/guest
  // preview run (no credits charged) and have not been re-run since signing
  // in. Export/save must not realize that value for free.
  const isGuestPreviewExport = hasAppliedOptimizations && optimizationOrigin === 'guest_preview';

  // Use store data when:
  // 1. Store has resume data (includes manual edits from ManualDataEditor)
  // 2. Store has applied optimizations
  // 3. showOptimized is true
  // Use prop data only as fallback when store is empty
  const useStoreData = Boolean(storeOriginalResume) || hasAppliedOptimizations || showOptimized || !propResumeData;

  // Compute active resume reactively
  // Fixed: Call getActiveResume() directly without memoizing on the function reference
  // The function itself is stable, but we need to recompute when the data it depends on changes
  const storeActiveResume = useMemo(() => {
    if (!useStoreData) return null;
    // getActiveResume() internally uses showOptimized, optimizations, isSaudiNational, originalResume
    // We must depend on these values so the memo recomputes when editor saves or optimizations change
    return getActiveResume();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useStoreData, getActiveResume, storeOriginalResume, optimizations, showOptimized, isSaudiNational]);

  // Determine which resume to use
  const resumeData = useStoreData
    ? (storeActiveResume || storeOriginalResume || propResumeData)
    : propResumeData;
  const renderedInputs = JSON.stringify([resumeData, selectedTemplate.id, contentDirection, displayOptions]);
  const currentStoreInputs = storeExportInputs();
  useLayoutEffect(() => {
    renderedInputsRef.current = renderedInputs;
    if (capturedInputsRef.current && (capturedInputsRef.current.rendered !== renderedInputs || capturedInputsRef.current.store !== currentStoreInputs)) {
      // A changed document/layout cannot publish an earlier review or async result.
      exportAttemptIdRef.current += 1;
      capturedInputsRef.current = null;
      textReviewGenerationRef.current += 1;
      setTextPdfReview(null);
      setPdfRecovery(null);
      setPdfStatus(null);
      setExportError(null);
      setIsDownloading(false);
      setIsDownloadingDocx(false);
    }
  }, [renderedInputs, currentStoreInputs, optimizationMetrics]);
  const hasRealResume = Boolean(resumeData?.basics?.name);
  const galleryRef = useRef<HTMLDivElement>(null);
  const pdfWarningId = useId();
  const [hasArabicExportText, setHasArabicExportText] = useState(false);
  useLayoutEffect(() => {
    const preview = galleryRef.current?.querySelector<HTMLElement>('[data-resume-preview]');
    setHasArabicExportText(Boolean(hasRealResume && preview && containsArabic(preview.textContent ?? '') &&
      containsArabic(cloneVisiblePdfPreview(preview).textContent ?? '')));
  }, [renderedInputs, hasRealResume]);
  const exportFailureMessage = t(
    'sections.templates.export.failed',
    'Export failed. Please try again, or switch to the ATS-friendly template and retry.'
  );
  const exportTimeoutMessage = t(
    'sections.templates.export.timeout',
    'Export is taking unusually long — bring this browser tab into focus (some browsers pause rendering work in background tabs) and try again.'
  );
  // A rate limit and a renderer still warming up are both retryable and neither is
  // about background tabs — telling the user to focus the tab was actively wrong.
  const exportBusyMessage = t(
    'sections.templates.export.busy',
    'The PDF renderer was busy. Wait a few seconds and press Download again.'
  );

  // Filter to only active templates (Modern, Classic, Technical)
  const activeTemplates = useMemo(() => {
    const allowedCategories = [TEMPLATE_CATEGORIES.MODERN, TEMPLATE_CATEGORIES.CLASSIC, TEMPLATE_CATEGORIES.TECHNICAL, TEMPLATE_CATEGORIES.EXECUTIVE];
    return resumeTemplates.filter(t => allowedCategories.includes(t.category));
  }, []);

  // Merged data for display - reactive to all state changes
  const displayData = useMemo((): Partial<ResumeSchema> => {
    const data = useStoreData
      ? (storeActiveResume || storeOriginalResume || propResumeData || SAMPLE_RESUME)
      : (propResumeData || SAMPLE_RESUME);

    return data;
  }, [useStoreData, storeActiveResume, storeOriginalResume, propResumeData]);

  // Calculate optimal initial scale based on viewport
  useLayoutEffect(() => {
    if (isManuallyZoomed) return;

    const handleResize = () => {
      const width = window.innerWidth;
      // A4 width in pixels at 96 DPI = 210mm * 96 / 25.4 ≈ 793px
      const a4WidthPx = 793;

      if (width < 640) { // Mobile
        // MainContent p-4 (32px) + GlassCard border (2px) + scroll container p-2 (16px) = 50px
        const totalPadding = 16 * 2 + 2 + 8 * 2; // 50px
        const mobileAvailable = width - totalPadding;
        const mobileScale = mobileAvailable / a4WidthPx;
        setScale(Math.max(mobileScale, 0.35)); // Min 0.35 for very small screens
      } else if (width < 1024) { // Tablet, no formatting panel
        const tabletPadding = 24 * 2 + 16 * 2;
        const tabletScale = (width - tabletPadding) / a4WidthPx;
        setScale(Math.max(Math.min(tabletScale, 0.9), 0.65));
      } else if (width < 1280) { // Small desktop
        const formattingPanelWidth = showAdvancedFormatting ? 288 + 24 : 0;
        const previewPadding = 24 * 2;
        const shellPadding = 32;
        const available = width - formattingPanelWidth - previewPadding - shellPadding;
        const fittedScale = available / a4WidthPx;
        setScale(Math.max(Math.min(fittedScale, 0.9), 0.65));
      } else {
        setScale(0.9); // Desktop: 90% scale for "fit" look with margins
      }
    };

    handleResize(); // Initial call
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isManuallyZoomed, showAdvancedFormatting]);


  // Zoom controls
  const handleZoomIn = () => {
    setIsManuallyZoomed(true);
    setScale(prev => Math.min(prev + 0.1, 1.5));
  };

  const handleZoomOut = () => {
    setIsManuallyZoomed(true);
    setScale(prev => Math.max(prev - 0.1, 0.4));
  };

  const handleResetZoom = () => {
    setIsManuallyZoomed(false);
    // Resetting manually zoomed flag will trigger the useLayoutEffect to re-calculate optimal scale
  };

  // Drag handlers for moveable template bar
  const handleDragStart = useCallback((e: ReactMouseEvent | ReactTouchEvent) => {
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;

    dragRef.current = {
      startX: clientX,
      startY: clientY,
      initialX: barPosition.x,
      initialY: barPosition.y,
    };
    setIsDragging(true);
  }, [barPosition]);

  const handleDragMove = useCallback((e: MouseEvent | TouchEvent) => {
    if (!dragRef.current || !isDragging) return;

    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;

    const deltaX = clientX - dragRef.current.startX;
    const deltaY = clientY - dragRef.current.startY;

    setBarPosition({
      x: dragRef.current.initialX + deltaX,
      y: dragRef.current.initialY + deltaY,
    });
  }, [isDragging]);

  const handleDragEnd = useCallback(() => {
    setIsDragging(false);
    dragRef.current = null;
  }, []);

  const handleDragHandleKeyDown = useCallback((e: ReactKeyboardEvent) => {
    const delta = {
      ArrowLeft: { x: -DRAG_HANDLE_KEYBOARD_STEP_PX, y: 0 },
      ArrowRight: { x: DRAG_HANDLE_KEYBOARD_STEP_PX, y: 0 },
      ArrowUp: { x: 0, y: -DRAG_HANDLE_KEYBOARD_STEP_PX },
      ArrowDown: { x: 0, y: DRAG_HANDLE_KEYBOARD_STEP_PX },
    }[e.key];
    if (!delta) return;
    e.preventDefault();
    setBarPosition((prev) => ({ x: prev.x + delta.x, y: prev.y + delta.y }));
  }, []);

  // Attach global listeners when dragging
  useLayoutEffect(() => {
    if (isDragging) {
      window.addEventListener('mousemove', handleDragMove);
      window.addEventListener('mouseup', handleDragEnd);
      window.addEventListener('touchmove', handleDragMove, { passive: true });
      window.addEventListener('touchend', handleDragEnd);
      return () => {
        window.removeEventListener('mousemove', handleDragMove);
        window.removeEventListener('mouseup', handleDragEnd);
        window.removeEventListener('touchmove', handleDragMove);
        window.removeEventListener('touchend', handleDragEnd);
      };
    }
  }, [isDragging, handleDragMove, handleDragEnd]);

  // Download PDF — Server-side Puppeteer rendering
  const performDownloadPdf = async (attempt: NonNullable<typeof pdfRecovery>, finishPdf?: ReturnType<typeof startFunnelAttempt>) => {
    const { resume: exportResume, preview: previewSnapshot } = attempt;
    if (isDownloading || !isCurrentExport(attempt.id)) return;
    finishPdf ??= startFunnelAttempt('pdf_export_finished', i18n?.language);
    setIsDownloading(true);
    setExportError(null);
    analytics.trackExportClicked(attempt.templateId, 'pdf');
    const clone = previewSnapshot.cloneNode(true) as HTMLElement;
    let stage = 'prepare';
    let httpStatus: number | undefined;
    const operationId = crypto.randomUUID();
    const reportFailure = (code: string, outcome: UserOutcome = 'pdf_export_failed') => Sentry.captureException(new Error('pdf/export-failed'), {
      tags: { 'watheq.outcome': outcome, area: 'pdf-export', templateId: attempt.templateId, stage, code, status: String(httpStatus ?? 0) },
      fingerprint: [outcome], extra: { httpStatus, operationId },
    });

    try {
      const filename = getSmartFilename(exportResume, attempt.templateId, 'pdf');
      const styledArabic = attempt.blocks.some(block => block.runs.some(run => containsArabic(run.text)));
      let requestBody: Record<string, unknown>;
      if (styledArabic) {
        requestBody = { format: 'styled', blocks: attempt.blocks, presentation: attempt.presentation,
          margins: { marginTop: attempt.marginTop, marginBottom: attempt.marginBottom, marginSide: attempt.marginSide },
          templateId: attempt.templateId, filename: filename.replace(/\.pdf$/, '') };
      } else {

        // 1. Clone DOM off-screen
        clone.style.position = 'absolute';
        clone.style.left = '-9999px';
        clone.style.top = '0';
        document.body.appendChild(clone);

        // 2. Run pagination mutations
        const wrapper = (
          clone.closest?.('[style*="transform"]') as HTMLElement | null
          ?? clone.parentElement?.closest?.('[style*="transform"]') as HTMLElement | null
        );
        if (wrapper) {
          wrapper.style.transform = 'none';
          wrapper.style.width = '210mm';
        }
        if (clone.style.transform) clone.style.transform = 'none';
        clone.style.width = '210mm';

        const innerTf = clone.querySelectorAll('[style*="transform"]');
        innerTf.forEach(el => {
          const htmlEl = el as HTMLElement;
          htmlEl.style.transform = 'none';
          htmlEl.style.width = '210mm';
          htmlEl.style.maxWidth = '100%';
          htmlEl.style.height = 'auto'; // let height grow organically
          htmlEl.style.minHeight = 'auto'; // Must NOT be 297mm — that forces a full-page blank gap when content is shorter
        });

        clone.style.overflow = 'visible';
        clone.style.boxSizing = 'border-box';

        // 3. inline all images as base64 so Puppeteer doesn't need to load external URLs.
        // Images are independent, so fetch them concurrently.
        const images = clone.querySelectorAll('img');
        await Promise.all(Array.from(images).map(async (img) => {
          try {
            if (img.src && !img.src.startsWith('data:')) {
              const res = await fetch(img.src);
              const imageBlob = await res.blob();
              const base64Data = await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.readAsDataURL(imageBlob);
              });
              img.src = base64Data as string;
            }
          } catch (e) {
            console.warn('Could not inline image for PDF:', summarizeErrorForConsole(e));
          }
        }));
        if (!isCurrentExport(attempt.id)) return;

        // 4. Remove no-print elements
        clone.querySelectorAll('[data-no-print]').forEach(el => el.remove());
        forceLightThemeForPdf(clone);

        // 5. Capture HTML + styles (STRIP off-screen positioning first!)
        clone.style.position = 'static';
        clone.style.left = '0';
        clone.style.top = '0';
        const html = clone.outerHTML;

        // Capture all internal <style> blocks
        const inlineStyles = Array.from(document.querySelectorAll('style'))
          .map(style => style.innerHTML)
          .join('\n');

        // Capture and fetch all external <link rel="stylesheet"> files
        const linkTags = document.querySelectorAll('link[rel="stylesheet"]');
        const hrefs = Array.from(linkTags).map(link => (link as HTMLLinkElement).href);
        const externalStyles = await Promise.all(
          hrefs.map(async href => {
            try {
              const resp = await fetch(href);
              return await resp.text();
            } catch {
              return '';
            }
          })
        );
        if (!isCurrentExport(attempt.id)) return;

        const styles = inlineStyles + '\n' + externalStyles.join('\n');

        clone.remove();
        requestBody = { html, styles, templateId: attempt.templateId, filename: filename.replace('.pdf', ''), direction: attempt.direction };
      }

      // 5. Send to Server (Netlify Function)
      stage = 'request';
      const response = await fetch('/.netlify/functions/generate-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-watheq-operation-id': operationId },
        body: JSON.stringify(requestBody),
        // Without this the client waits out the gateway's own kill, then starts a
        // second slow path on top of it.
        signal: AbortSignal.timeout(SERVER_PDF_TIMEOUT_MS),
      });
      if (!isCurrentExport(attempt.id)) return;

      httpStatus = response.status;
      if (!response.ok) {
        if (styledArabic && response.status === 422) {
          setPdfRecovery(attempt);
          setExportError(t('sections.templates.export.styledUnsupported', 'This Arabic PDF could not preserve every character safely. Choose DOCX or review the Text PDF layout.'));
          reportFailure('styled_unsupported');
          analytics.trackExportFailed(attempt.templateId, 'pdf', 'styled_unsupported');
          finishPdf('unsupported');
          return;
        }
        // 429 (rate limited) and 503 (renderer still starting) are both 'try again
        // shortly', not 'your export is broken'. Rasterising the page instead would
        // spend 20 more seconds to produce a worse PDF for a problem that fixes
        // itself, so these say so and stop.
        if (response.status === 429 || response.status === 503) {
          reportFailure(`server_${response.status}`);
          analytics.trackExportFailed(attempt.templateId, 'pdf', `server_${response.status}`);
          finishPdf(response.status === 429 ? 'rate_limited' : 'renderer_busy');
          setExportError(exportBusyMessage);
          setPdfRecovery(attempt);
          return;
        }
        throw new Error(`[PDFDownload] Server error: ${response.status}`);
      }

      stage = 'response';
      const blob = await response.blob();
      if (!isCurrentExport(attempt.id)) return;
      if (!blob.size) {
        reportFailure('empty_file', 'pdf_corrupt');
        setPdfRecovery(attempt);
        setExportError(exportFailureMessage);
        analytics.trackExportFailed(attempt.templateId, 'pdf', 'empty_file');
        finishPdf('empty_pdf');
        return;
      }
      stage = 'text_check';
      const quality = await checkPdfBlob(blob, expectedPdfText(exportResume, previewSnapshot));
      if (!isCurrentExport(attempt.id)) return;
      if (quality.state === 'unverified') {
        setPdfRecovery({ ...attempt, blob });
        const readerUnavailable = ['reader_unavailable', 'reader_error', 'timeout'].includes(quality.reason ?? '');
        setExportError(readerUnavailable
          ? t('sections.templates.export.verificationUnavailable', 'PDF text verification is temporarily unavailable. Retry PDF or choose another export option.')
          : t('sections.templates.export.unverified', 'Selectable text could not be verified. Review this PDF before using it.'));
        reportFailure('text_unverified', pdfOutcome(quality.reason));
        analytics.trackExportFailed(attempt.templateId, 'pdf_unverified', quality.reason ?? 'text_check');
        finishPdf('text_unverified');
        return;
      }

      // 6. Mobile-safe Download
      // iOS Safari frequently blocks navigator.share or blob URLs after async fetch delays.
      // Data URLs bypass the transient user activation restriction and trigger the native iOS download prompt.
      stage = 'download';
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

      if (isIOS) {
        const reader = new FileReader();
        reader.onloadend = () => {
          if (!isCurrentExport(attempt.id)) return;
          const a = document.createElement('a');
          a.style.display = 'none';
          a.href = reader.result as string;
          a.download = typeof filename === 'string' && filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          finishPdf(typeof reader.result === 'string' ? undefined : 'export_failed');
        };
        reader.readAsDataURL(blob);
      } else {
        saveAs(blob, typeof filename === 'string' && filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
        finishPdf();
      }

      analytics.trackExportSuccess(attempt.templateId, 'pdf_text_checked');
      setPdfRecovery(null);
      setPdfStatus(t('sections.templates.export.textChecked', 'Selectable text checked'));
      requestValueMomentFeedbackPrompt('export_success');
      useResumeStore.getState().setHasDownloaded(true);

    } catch (err) {
      if (!isCurrentExport(attempt.id)) return;
      reportFailure(err instanceof DOMException && err.name === 'TimeoutError' ? 'timeout' : 'export_failed');
      console.error('[PDFDownload] Export failed', { stage, httpStatus, templateId: attempt.templateId });
      analytics.trackExportFailed(attempt.templateId, 'pdf', 'server_error');
      finishPdf(err instanceof DOMException && err.name === 'TimeoutError' ? 'timeout' : 'export_failed');
      setPdfRecovery(attempt);
      setExportError(exportFailureMessage);
    } finally {
      clone.remove();
      if (isCurrentExport(attempt.id)) setIsDownloading(false);
    }
  };

  const downloadTextPdf = async (attempt: NonNullable<typeof pdfRecovery>) => {
    if (isDownloading || !isCurrentExport(attempt.id) || textPdfReview !== attempt) return;
    const finishPdf = startFunnelAttempt('pdf_export_finished', i18n?.language);
    const reviewGeneration = textReviewGenerationRef.current;
    const current = () => isCurrentExport(attempt.id) && reviewGeneration === textReviewGenerationRef.current;
    setIsDownloading(true);
    setExportError(null);
    try {
      if (!current()) return;
      const filename = getSmartFilename(attempt.resume, attempt.templateId, 'pdf').replace(/\.pdf$/, '-text.pdf');
      const response = await fetch('/.netlify/functions/generate-pdf', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'text', blocks: attempt.blocks, templateId: attempt.templateId, filename: filename.replace(/\.pdf$/, '') }),
        signal: AbortSignal.timeout(SERVER_PDF_TIMEOUT_MS),
      });
      if (!current()) return;
      if (!response.ok) {
        let code: unknown;
        try { code = (await response.json() as { code?: unknown }).code; } catch { /* Bounded local recovery copy. */ }
        if (!current()) return;
        reportUserOutcome('pdf_export_failed');
        setExportError(code === 'pdf/text-unsupported'
          ? t('sections.templates.export.textUnsupported', 'Text PDF cannot safely render this content. Combined Arabic marks, compatibility ligatures, unsupported scripts or ASCII hyphens before Arabic-Indic or Eastern Arabic digits may need another export option.')
          : code === 'pdf/text-font-unavailable'
            ? t('sections.templates.export.textUnavailable', 'Text PDF is temporarily unavailable. Try again or choose another export option.')
            : response.status === 429 || response.status === 503 ? exportBusyMessage : exportFailureMessage);
        finishPdf(code === 'pdf/text-unsupported' ? 'unsupported' : response.status === 429 ? 'rate_limited'
          : response.status === 503 || code === 'pdf/text-font-unavailable' ? 'renderer_busy' : 'export_failed');
        return;
      }
      const blob = await response.blob();
      if (!current()) return;
      if (!blob.size) { reportUserOutcome('pdf_corrupt'); setExportError(exportFailureMessage); finishPdf('empty_pdf'); return; }
      const quality = await checkPdfBlob(blob, expectedPdfText(attempt.resume, attempt.preview));
      if (!current()) return;
      if (quality.state !== 'text_checked') {
        finishPdf('text_unverified');
        reportUserOutcome(pdfOutcome(quality.reason));
        setExportError(t('sections.templates.export.textUnverified', 'Text PDF did not pass the text check. Choose another export option.'));
        return;
      }
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      if (isIOS) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('PDF read failed'));
          reader.onerror = () => reject(new Error('PDF read failed'));
          reader.readAsDataURL(blob);
        });
        if (!current()) return;
        const anchor = document.createElement('a');
        anchor.href = dataUrl; anchor.download = filename;
        document.body.append(anchor); anchor.click(); anchor.remove();
      } else {
        if (!current()) return;
        saveAs(blob, filename);
      }
      setTextPdfReview(null);
      textReviewGenerationRef.current += 1;
      setPdfRecovery(null);
      setPdfStatus(t('sections.templates.export.textPdfChecked', 'Text PDF — selectable text checked'));
      analytics.trackExportSuccess(attempt.templateId, 'pdf_text_checked');
      requestValueMomentFeedbackPrompt('export_success');
      useResumeStore.getState().setHasDownloaded(true);
      finishPdf();
    } catch (error) {
      if (current()) {
        reportUserOutcome('pdf_export_failed');
        setExportError(exportFailureMessage);
        finishPdf(error instanceof DOMException && error.name === 'TimeoutError' ? 'timeout' : 'export_failed');
      }
    } finally {
      if (isCurrentExport(attempt.id)) setIsDownloading(false);
    }
  };

  const downloadImageOnlyPdf = async (attempt: NonNullable<typeof pdfRecovery>) => {
    const { resume: exportResume, preview: previewSnapshot } = attempt;
    if (isDownloading || !isCurrentExport(attempt.id)) return;
    const finishPdf = startFunnelAttempt('pdf_export_finished', i18n?.language);
    setIsDownloading(true);
    setExportError(null);
      try {
        // Dynamic import to keep bundle size small
        const [{ toCanvas }, { jsPDF }] = await Promise.all([
          import('html-to-image'),
          import('jspdf')
        ]);
        if (!isCurrentExport(attempt.id)) return;


        // Capture an isolated light clone so fallback export never mutates the live preview.
        // html-to-image can rasterize a blank page when a capture target sits at
        // a large negative x-offset, especially on mobile Safari. Keep it in the
        // viewport, behind the app, instead of rendering it visibly to the user.
        const fallbackHost = document.createElement('div');
        fallbackHost.setAttribute('data-pdf-capture-host', 'true');
        fallbackHost.setAttribute('aria-hidden', 'true');
        fallbackHost.setAttribute('inert', '');
        Object.assign(fallbackHost.style, {
          position: 'fixed',
          top: '0',
          left: '0',
          zIndex: '-1',
          width: '210mm',
          minHeight: '1px',
          overflow: 'visible',
          pointerEvents: 'none',
        });
        const fallbackClone = previewSnapshot.cloneNode(true) as HTMLElement;
        fallbackClone.style.position = 'static';
        fallbackClone.style.left = '';
        fallbackClone.style.top = '';
        fallbackClone.style.width = '210mm';
        fallbackClone.style.overflow = 'visible';
        fallbackClone.style.boxSizing = 'border-box';
        fallbackHost.appendChild(fallbackClone);
        document.body.appendChild(fallbackHost);
        forceLightThemeForPdf(fallbackClone);
        fallbackClone.querySelectorAll('[data-no-print]').forEach((element) => element.remove());
        fallbackClone.querySelectorAll('[style*="transform"]').forEach((element) => {
          const htmlElement = element as HTMLElement;
          htmlElement.style.transform = 'none';
          htmlElement.style.width = '210mm';
          htmlElement.style.maxWidth = '100%';
          htmlElement.style.height = 'auto';
          htmlElement.style.minHeight = 'auto';
        });
        let canvas: HTMLCanvasElement;
        let captureTimeout: number | undefined;
        let captureTimedOut = false;
        try {
          // Font/image/layout preparation and html-to-image can both await
          // suspended animation frames. Bound the complete capture, then
          // remove its isolated DOM even when preparation never resumes.
          canvas = await Promise.race([
            (async () => {
              await waitForPdfCaptureLayout(fallbackClone);
              if (captureTimedOut || !isCurrentExport(attempt.id)) throw new Error('PDF capture expired');
              return toCanvas(fallbackClone, {
                pixelRatio: 2,
                cacheBust: true,
                backgroundColor: '#ffffff',
                style: { transform: 'none' },
              });
            })(),
            new Promise<never>((_, reject) => {
              captureTimeout = window.setTimeout(() => {
                captureTimedOut = true;
                reject(new Error('CLIENT_FALLBACK_TIMEOUT'));
              }, CLIENT_FALLBACK_TIMEOUT_MS);
            }),
          ]);
        } finally {
          window.clearTimeout(captureTimeout);
          fallbackHost.remove();
        }
        if (!isCurrentExport(attempt.id)) return;

        if (isCanvasBlank(canvas)) {
          throw new Error('[PDFDownload] Client-side fallback produced a blank canvas');
        }

        const imgData = canvas.toDataURL('image/png');
        
        // Output to jsPDF (A4)
        const pdf = new jsPDF({ format: 'a4', orientation: 'portrait', unit: 'mm' });
        const pdfWidth = pdf.internal.pageSize.getWidth();
        const a4Height = pdf.internal.pageSize.getHeight();
        
        // Use the user's selected margins, defaulting to 0.75in (19.05mm)
        const mt = attempt.marginTop ? attempt.marginTop * 25.4 : 19.05;
        const mb = attempt.marginBottom ? attempt.marginBottom * 25.4 : 19.05;
        
        // Printable area height
        const printableHeight = a4Height - mt - mb;
        
        // Pixel math scaling
        const pxPerMm = canvas.width / pdfWidth;
        const printableHeightPx = printableHeight * pxPerMm;
        
        // Intelligent pixel-scanning engine to find a clean horizontal slice through the canvas 
        // without cutting across text pixels.
        const findSafeBottomPx = (targetBottomPx: number) => {
          try {
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) return targetBottomPx;
            const searchRangePx = Math.floor(25.4 * pxPerMm); // scan upwards up to 1 inch
            for (let y = Math.floor(targetBottomPx); y >= Math.floor(targetBottomPx - searchRangePx) && y > 0; y--) {
              const imgData = ctx.getImageData(0, y, canvas.width, 1).data;
              let isWhite = true;
              // Sample aggressively (every 16th pixel) for blazing fast performance
              for (let i = 0; i < imgData.length; i += 16) {
                // If pixel is visually dark and opaque, this row contains text
                if ((imgData[i] < 250 || imgData[i+1] < 250 || imgData[i+2] < 250) && imgData[i+3] > 10) {
                  isWhite = false;
                  break;
                }
              }
              if (isWhite) return y; // Empty row found!
            }
          } catch {
            // Ignore tainted canvas errors securely
          }
          return targetBottomPx; // Fallback to raw math
        };

        const canvasTotalHeight = canvas.height;
        let currentTopPx = 0;
        let isFirstPage = true;
        
        while (currentTopPx < canvasTotalHeight) {
          if (!isFirstPage) pdf.addPage();
          
          let maxBottomPx = currentTopPx + printableHeightPx;
          let imgYMm = mt;
          
          if (isFirstPage) {
            // Page 1 naturally incorporates the DOM's padding-top, allowing an extended initial printable slice
            maxBottomPx = (mt + printableHeight) * pxPerMm;
            imgYMm = 0; 
          }
          
          if (maxBottomPx > canvasTotalHeight) maxBottomPx = canvasTotalHeight;
          
          let safeBottomPx = maxBottomPx;
          if (maxBottomPx < canvasTotalHeight) {
            safeBottomPx = findSafeBottomPx(maxBottomPx);
          }
          
          const chunkHeightMm = (safeBottomPx - currentTopPx) / pxPerMm;
          const yOffsetMm = currentTopPx / pxPerMm;
          const yImgInPdf = imgYMm - yOffsetMm;
          
          // 'FAST' applies FlateDecode to the bitmap; omitting it makes jsPDF embed
          // raw DeviceRGB (~15MB for one A4 page). The constant alias lets every page
          // reference one shared, compressed image XObject instead of re-embedding it.
          pdf.addImage(imgData, 'PNG', 0, yImgInPdf, pdfWidth, canvasTotalHeight / pxPerMm, 'resume-canvas', 'FAST');
          
          // Mask elements spilling out ABOVE the safe chunk (on pages 2+)
          if (imgYMm > 0) {
            pdf.setFillColor(255, 255, 255);
            pdf.rect(0, 0, pdfWidth, imgYMm, 'F');
          }
          
          // Mask elements spilling out BELOW the safe chunk completely protecting the bottom margin
          pdf.setFillColor(255, 255, 255);
          pdf.rect(0, imgYMm + chunkHeightMm, pdfWidth, a4Height - (imgYMm + chunkHeightMm), 'F');
          
          currentTopPx = safeBottomPx;
          isFirstPage = false;
        }
        
        const filename = getSmartFilename(exportResume, attempt.templateId, 'pdf');
        const finalFilename = typeof filename === 'string' && filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
        if (!isCurrentExport(attempt.id)) return;
        const blob = pdf.output('blob');
        const quality = await checkPdfBlob(blob, expectedPdfText(exportResume, previewSnapshot));
        if (!isCurrentExport(attempt.id)) return;
        const outcome = pdfOutcome(quality.reason);
        if (outcome === 'pdf_corrupt' || outcome === 'pdf_blank') {
          reportUserOutcome(outcome);
          setExportError(exportFailureMessage);
          finishPdf('export_failed');
          return;
        }
        saveAs(blob, finalFilename);
        finishPdf();

        analytics.trackExportSuccess(attempt.templateId, 'pdf_image');
        setPdfRecovery(null);
        setPdfStatus(t('sections.templates.export.imagePrepared', 'Image-only PDF prepared — text cannot be selected.'));
        requestValueMomentFeedbackPrompt('export_success');
        useResumeStore.getState().setHasDownloaded(true);

      } catch (clientErr) {
        if (!isCurrentExport(attempt.id)) return;
        console.error('[PDFDownload] Client-side fallback also failed:', summarizeErrorForConsole(clientErr));
        const isBlankCanvas = clientErr instanceof Error && clientErr.message.includes('blank canvas');
        reportUserOutcome(isBlankCanvas ? 'pdf_blank' : 'pdf_export_failed');
        const isTimeout = clientErr instanceof Error && clientErr.message === 'CLIENT_FALLBACK_TIMEOUT';
        analytics.trackExportFailed(
          attempt.templateId,
          'pdf_image',
          isTimeout ? 'fallback_timeout' : isBlankCanvas ? 'fallback_blank' : 'client_fallback_error'
        );
        setExportError(isTimeout ? exportTimeoutMessage : exportFailureMessage);
        finishPdf(isTimeout ? 'timeout' : 'export_failed');
      } finally {
      if (isCurrentExport(attempt.id)) setIsDownloading(false);
      }
  };


  // Download DOCX using docx library (client-side)
  const performDownloadDocx = async (exportResume: ResumeSchema, attempt?: NonNullable<typeof pdfRecovery>, id = attempt?.id ?? exportAttemptIdRef.current) => {
    if (isDownloadingDocx || !isCurrentExport(id)) return;

    setIsDownloadingDocx(true);
    setExportError(null);
    analytics.trackExportClicked(attempt?.templateId ?? selectedTemplate.id, 'docx');
    try {
      // Get keywords and bold preference from store
      const store = useResumeStore.getState();
      const keywords = attempt?.keywords ?? store.optimizationMetrics?.jdKeywords ?? [];
      const boldKeywords = attempt?.boldKeywords ?? store.displayOptions?.boldKeywords ?? true;

      const { exportResumeAsDocx } = await import('../../services/exportDocx');
      if (!isCurrentExport(id)) return;
      const blob = await exportResumeAsDocx(exportResume, {
        keywords,
        boldKeywords,
        templateId: attempt?.templateId ?? selectedTemplate.id as TemplateId,
        direction: attempt?.direction ?? contentDirection,
      });
      if (!isCurrentExport(id)) return;
      if (!blob || blob.size === 0) throw new Error('DOCX export returned an empty file');
      const filename = getSmartFilename(exportResume, attempt?.templateId ?? selectedTemplate.id, 'docx');
      saveAs(blob, filename);

      analytics.trackExportSuccess(attempt?.templateId ?? selectedTemplate.id, 'docx');
      setPdfRecovery(null);
      requestValueMomentFeedbackPrompt('export_success');
      useResumeStore.getState().setHasDownloaded(true);
    } catch (err) {
      if (!isCurrentExport(id)) return;
      console.error('DOCX Download failed:', summarizeErrorForConsole(err));
      analytics.trackExportFailed(attempt?.templateId ?? selectedTemplate.id, 'docx', 'client_error');
      setExportError(exportFailureMessage);
    } finally {
      if (isCurrentExport(id)) setIsDownloadingDocx(false);
    }
  };

  const reviewAndDownload = async (action: 'pdf' | 'docx', confirmation = legacyConfirmation, id = exportAttemptIdRef.current) => {
    if (!hasRealResume || !resumeData || !isCurrentExport(id)) return;
    const finishPdf = action === 'pdf' ? startFunnelAttempt('pdf_export_finished', i18n?.language) : undefined;
    // Capture every export's input identity and canonical composition before the fingerprint's first await.
    const preview = action === 'pdf' ? document.querySelector<HTMLElement>('[data-resume-preview]') : null;
    const previewSnapshot = preview ? cloneVisiblePdfPreview(preview) : undefined;
    let blocks: TextPdfBlock[] = [], presentation: StyledPdfStyle[] = [];
    if (previewSnapshot) {
      const styledClone = previewSnapshot.cloneNode(true) as HTMLElement;
      styledClone.style.position = 'absolute'; styledClone.style.left = '-9999px';
      styledClone.style.direction = contentDirection;
      document.body.append(styledClone);
      try {
        forceLightThemeForPdf(styledClone);
        ({ blocks, styles: presentation } = captureStyledPdfSnapshot(styledClone));
      } finally { styledClone.remove(); }
    }
    capturedInputsRef.current = { rendered: renderedInputsRef.current, store: storeExportInputs() };
    const state = useResumeStore.getState();
    const baseline = state.originalResume ?? resumeData;
    const missingBaseline = !state.originalResume && state.optimizations.some(edit => edit.applied);
    let snapshot;
    try {
      snapshot = await createExportSnapshot(baseline, state.showOptimized && !!state.originalResume ? state.optimizations : [],
        { isSaudiNational: state.isSaudiNational });
    } catch (error) {
      if (!isCurrentExport(id)) return;
      console.error('[TemplatesSection] Export review failed:', summarizeErrorForConsole(error));
      setExportError(exportFailureMessage);
      finishPdf?.('preflight_failed');
      return;
    }
    if (!isCurrentExport(id)) return;
    // PDF uses captured DOM; reject if that preview was rendered from a different document.
    if (JSON.stringify(snapshot.resume) !== JSON.stringify(resumeData)) {
      setExportError(exportFailureMessage);
      finishPdf?.('preflight_failed');
      return;
    }
    const decision = reviewExport({ documentFingerprint: snapshot.documentFingerprint,
      includedEdits: snapshot.includedEdits, missingBaseline, legacyDocumentConfirmation: confirmation });
    if (decision.allowed === false) {
      if (decision.reason === 'legacy_review') {
        setPendingLegacyReview({ action, documentFingerprint: decision.documentFingerprint });
      } else {
        setExportError(t('sections.templates.export.reviewRequired', 'Review the highlighted changes before downloading.'));
        onReviewSections?.(decision.sectionIds);
        finishPdf?.('review_required');
      }
      return;
    }
    setPendingLegacyReview(null);
    if (action === 'pdf') {
      if (!previewSnapshot) {
        setExportError(exportFailureMessage);
        finishPdf?.('preflight_failed');
        return;
      }
      await performDownloadPdf({ id, resume: snapshot.resume, preview: previewSnapshot, blocks, presentation, templateId: selectedTemplate.id as TemplateId,
        direction: contentDirection, marginTop: state.displayOptions?.marginTop, marginBottom: state.displayOptions?.marginBottom, marginSide: state.displayOptions?.marginSide,
        keywords: [...(state.optimizationMetrics?.jdKeywords ?? [])], boldKeywords: state.displayOptions?.boldKeywords ?? true }, finishPdf);
    } else {
      await performDownloadDocx(snapshot.resume, undefined, id);
    }
  };

  useEffect(() => {
    if (!readyExportAction) return;
    const action = readyExportAction;
    setReadyExportAction(null);
    void reviewAndDownload(action);
    // The next render supplies the preview and document produced by the completed paid run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyExportAction]);

  // Public entry points — gate a guest-preview-origin export behind one
  // charged re-optimize before the real download runs.
  const handleDownloadPdf = async () => {
    const id = beginExport();
    if (isGuestPreviewExport) {
      setPendingExportAction('pdf');
      return;
    }
    await reviewAndDownload('pdf', legacyConfirmation, id);
  };

  const handleDownloadDocx = async () => {
    const id = beginExport();
    if (isGuestPreviewExport) {
      setPendingExportAction('docx');
      return;
    }
    await reviewAndDownload('docx', legacyConfirmation, id);
  };

  const handleConfirmReoptimizeAndExport = async () => {
    if (!pendingExportAction) return;
    const action = pendingExportAction;
    const id = exportAttemptIdRef.current;
    setIsReoptimizing(true);
    try {
      const result = await onRequirePaidReoptimize?.();
      if (!isCurrentExport(id)) return;
      if (!result) {
        // The re-run failed or was aborted (e.g. clarification modal
        // dismissed) — the optimize flow has already surfaced its own error;
        // just close this gate without exporting stale/free content.
        return;
      }
      setPendingExportAction(null);
      setReadyExportAction(action);
    } catch (err) {
      if (!isCurrentExport(id)) return;
      console.error('[TemplatesSection] Paid re-optimize before export failed:', summarizeErrorForConsole(err));
      setExportError(exportFailureMessage);
    } finally {
      if (isCurrentExport(id)) setIsReoptimizing(false);
    }
  };

  const handleSelectTemplate = (template: typeof resumeTemplates[0]) => {
    setSelectedTemplate(template);
    setExportError(null);
    setStoreTemplate(template.id as any);

    // Track template selection
    analytics.trackTemplateSelected(template.id);

    if (onSelectTemplate) {
      onSelectTemplate(template);
    }
  };

  return (
    <div ref={galleryRef} className="relative flex flex-col min-h-[700px] md:min-h-[800px]">
      {/* Full-Width Preview */}
      <GlassCard padding="none" className="flex-1 flex flex-col neu-card rounded-2xl overflow-hidden min-h-0 relative group">

        {/* Header Bar */}
        <div className="relative z-20 flex flex-col gap-2 border-b border-emerald-700/15 bg-emerald-50/50 p-3 backdrop-blur-sm md:p-5 dark:border-emerald-400/20 dark:bg-emerald-950/50">
          {/* Top row: title + desktop buttons */}
          <div className="flex items-center justify-between">
            <div className="min-w-0">
              <h3 className="text-base md:text-lg font-bold text-gray-900 dark:text-white transition-opacity duration-300 truncate">{templateName(selectedTemplate.id)}</h3>
              <p className="text-xs md:text-sm text-gray-600 dark:text-white/60 flex items-center gap-1.5 mt-0.5">
                <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                {t(`sections.templates.categories.${selectedTemplate.category.toLowerCase()}`, selectedTemplate.category.charAt(0).toUpperCase() + selectedTemplate.category.slice(1))}
                {contentLanguage && (
                  <span className="ms-2 px-2 py-0.5 bg-gray-200/50 dark:bg-white/10 rounded text-xs font-medium">
                    {contentLanguage === 'ar'
                      ? t('sections.templates.languageArabic', 'العربية')
                      : contentLanguage === 'mixed'
                        ? t('sections.templates.languageMixed', 'Mixed')
                        : t('sections.templates.languageEnglish', 'English')}
                  </span>
                )}
              </p>
            </div>

            {/* Desktop-only action buttons */}
            <div className="hidden md:flex gap-3">
              <GlassButton
                onClick={() => setIsEditorOpen(true)}
                variant="secondary"
                disabled={!hasRealResume}
                className="border border-gray-300 dark:border-white/20 text-gray-700 dark:text-white"
              >
                <Edit3 className="w-4 h-4 me-2" />
                {t('sections.templates.editData', 'Edit Data')}
              </GlassButton>

              {hasAppliedOptimizations && (
                <GlassButton
                  onClick={() => setIsCompareOpen(true)}
                  variant="secondary"
                  className="border border-gray-300 dark:border-white/20"
                >
                  <ArrowLeftRight className="w-4 h-4 me-2" />
                  {t('sections.templates.compare', 'View Changes')}
                </GlassButton>
              )}

              <GlassButton
                onClick={() => setShowAdvancedFormatting((value) => !value)}
                variant="secondary"
                className="border border-gray-300 dark:border-white/20 text-gray-700 dark:text-white"
                aria-pressed={showAdvancedFormatting}
              >
                <SlidersHorizontal className="w-4 h-4 me-2" />
                {showAdvancedFormatting
                  ? t('sections.templates.hideAdvancedFormatting', 'Hide formatting')
                  : t('sections.templates.advancedFormatting', 'Advanced formatting')}
              </GlassButton>

              <GlassButton
                onClick={handleDownloadPdf}
                aria-describedby={hasArabicExportText ? pdfWarningId : undefined}
                variant="primary"
                disabled={!hasRealResume || isDownloading}
                className="border border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800 dark:border-emerald-500 dark:bg-emerald-600 dark:hover:bg-emerald-500"
              >
                {isDownloading ? t('sections.templates.generating', 'Generating...') : (
                  <><Download className="w-4 h-4 me-2" />{hasArabicExportText ? t('sections.templates.downloadPdfAnyway', 'Download PDF anyway') : t('sections.templates.downloadPdf', 'Download PDF')}</>
                )}
              </GlassButton>

              <GlassButton
                onClick={handleDownloadDocx}
                variant="secondary"
                disabled={!hasRealResume || isDownloadingDocx}
                className="border border-gray-300 dark:border-white/20 text-gray-700 dark:text-white"
              >
                {isDownloadingDocx ? t('sections.templates.generating', 'Generating...') : (
                  <><FileText className="w-4 h-4 me-2" />{t('sections.templates.downloadDocx', 'Download DOCX')}</>
                )}
              </GlassButton>
            </div>
          </div>

          {/* Mobile-only action row */}
          <div className="flex md:hidden flex-wrap gap-1.5">
            <GlassButton
              onClick={handleDownloadPdf}
              aria-describedby={hasArabicExportText ? pdfWarningId : undefined}
              variant="primary"
              disabled={!hasRealResume || isDownloading}
              size="sm"
              className="bg-gradient-to-r from-emerald-500 to-teal-500 border-0 shadow-lg !px-2.5 !py-1.5 !rounded-lg !text-xs"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span className="ms-1">{hasArabicExportText ? t('sections.templates.downloadPdfAnyway', 'Download PDF anyway') : t('sections.templates.mobilePdf', 'PDF file')}</span>
            </GlassButton>

            <GlassButton
              onClick={handleDownloadDocx}
              variant="secondary"
              disabled={!hasRealResume || isDownloadingDocx}
              size="sm"
              className="border border-gray-300 dark:border-white/20 text-gray-700 dark:text-white !px-2.5 !py-1.5 !rounded-lg !text-xs"
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span className="ms-1">{t('sections.templates.mobileDocx', 'DOCX file')}</span>
            </GlassButton>

            <GlassButton
              onClick={() => setIsEditorOpen(true)}
              variant="secondary"
              disabled={!hasRealResume}
              size="sm"
              className="border border-gray-300 dark:border-white/20 text-gray-700 dark:text-white !px-2.5 !py-1.5 !rounded-lg !text-xs"
            >
              <Edit3 className="w-3.5 h-3.5 shrink-0" />
              <span className="ms-1">{t('sections.templates.editData', 'Edit')}</span>
            </GlassButton>

            {hasAppliedOptimizations && (
              <GlassButton
                onClick={() => setIsCompareOpen(true)}
                variant="secondary"
                size="sm"
                className="border border-gray-300 dark:border-white/20 !px-2.5 !py-1.5 !rounded-lg !text-xs"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
                <span className="ms-1">{t('sections.templates.compare', 'Changes')}</span>
              </GlassButton>
            )}

            <GlassButton
              onClick={() => setShowAdvancedFormatting((value) => !value)}
              variant="secondary"
              size="sm"
              className="border border-gray-300 dark:border-white/20 text-gray-700 dark:text-white !px-2.5 !py-1.5 !rounded-lg !text-xs"
              aria-pressed={showAdvancedFormatting}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span className="ms-1">
                {showAdvancedFormatting
                  ? t('sections.templates.hideAdvancedFormatting', 'Hide formatting')
                  : t('sections.templates.advancedFormatting', 'Advanced formatting')}
              </span>
            </GlassButton>
          </div>

          {showAdvancedFormatting && <KeywordBoldingToggle />}
          <div role="status" aria-label={t('sections.templates.export.pdfCompatibility', 'PDF compatibility')} aria-atomic="true" className="text-sm text-ink">
            {hasArabicExportText && (
              <p id={pdfWarningId}>{t('sections.templates.export.arabicPdfWarning', 'Some PDF readers may change the order of Arabic letters or miss words in a search. If the application accepts Word files, you can also download a Word version.')}</p>
            )}
          </div>

          {exportError && (
            <div
              role="alert"
              aria-live="polite"
              className="flex items-start gap-2 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-300" />
              <p>{exportError}</p>
            </div>
          )}
          {pdfStatus && <p role="status" className="text-sm text-green-700 dark:text-green-300">{pdfStatus}</p>}
          {pdfRecovery && (
            <div className="space-y-2 rounded-lg border border-amber-500/40 p-3 text-sm text-ink" role="group" aria-label={t('sections.templates.export.recovery', 'PDF export options')}>
              <div className="flex flex-wrap gap-2">
                <Dialog open={!!textPdfReview} onOpenChange={open => {
                  textReviewGenerationRef.current += 1;
                  setTextPdfReview(open && isCurrentExport(pdfRecovery.id) ? pdfRecovery : null);
                }}>
                  <DialogTrigger asChild>
                    <button type="button" className={RECOVERY_BUTTON_CLASS} disabled={isDownloading || isDownloadingDocx || !pdfRecovery.blocks.length}>{t('sections.templates.export.reviewTextPdf', 'Review Text PDF')}</button>
                  </DialogTrigger>
                  <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
                    <DialogTitle>{t('sections.templates.export.reviewTextPdf', 'Review Text PDF')}</DialogTitle>
                    <DialogDescription>{t('sections.templates.export.textPreviewDescription', 'This is a different plain layout with one left margin. Arabic and Latin text or links may use separate rows. Review every fact and link before downloading; the PDF must still pass the text check. This does not guarantee ATS compatibility.')}</DialogDescription>
                    <p className="text-sm">{t('sections.templates.export.textLimits', 'Some combined Arabic marks, compatibility ligatures, unsupported scripts and ASCII hyphens before Arabic-Indic or Eastern Arabic digits (including negative values, ranges and dates) cannot be rendered safely. Other export options remain available.')}</p>
                    <div className="space-y-3 rounded border bg-white p-4 text-black" dir="ltr">
                      {textPdfReview?.blocks.map((block, index) => (
                        <div key={index} className={block.kind === 'title' ? 'text-lg font-semibold' : block.kind === 'heading' ? 'font-semibold' : ''}>
                          {block.runs.map((run, runIndex) => <div key={runIndex} className="whitespace-pre-wrap break-words" dir="auto">{run.href ? <a href={run.href} target="_blank" rel="noopener noreferrer" className="underline">{run.text}</a> : run.text}</div>)}
                        </div>
                      ))}
                    </div>
                    {exportError && <p role="alert" className="text-sm text-red-700 dark:text-red-200">{exportError}</p>}
                    <div className="flex flex-wrap justify-end gap-2">
                      <DialogClose asChild><button type="button" className={RECOVERY_BUTTON_CLASS}>{t('sections.templates.export.closeTextReview', 'Back to export options')}</button></DialogClose>
                      <button type="button" className={RECOVERY_BUTTON_CLASS} disabled={isDownloading || !textPdfReview} onClick={() => textPdfReview && void downloadTextPdf(textPdfReview)}>{t('sections.templates.export.downloadTextPdf', 'Download Text PDF')}</button>
                    </div>
                  </DialogContent>
                </Dialog>
                <button type="button" className={RECOVERY_BUTTON_CLASS} disabled={isDownloading || isDownloadingDocx} onClick={() => void performDownloadPdf(pdfRecovery)}>{t('sections.templates.export.retry', 'Retry PDF')}</button>
                <button type="button" className={RECOVERY_BUTTON_CLASS} disabled={isDownloading || isDownloadingDocx} onClick={() => void performDownloadDocx(pdfRecovery.resume, pdfRecovery)}>{t('sections.templates.export.downloadDocx', 'Download DOCX')}</button>
                {pdfRecovery.blob && <button type="button" className={RECOVERY_BUTTON_CLASS} disabled={isDownloading || isDownloadingDocx} onClick={() => {
                  if (!isCurrentExport(pdfRecovery.id)) return;
                  const finishPdf = startFunnelAttempt('pdf_export_finished', i18n?.language);
                  try {
                    saveAs(pdfRecovery.blob!, getSmartFilename(pdfRecovery.resume, pdfRecovery.templateId, 'pdf'));
                    finishPdf();
                  } catch (error) {
                    finishPdf('export_failed');
                    throw error;
                  }
                  analytics.trackExportSuccess(pdfRecovery.templateId, 'pdf_unverified');
                  setPdfRecovery(null);
                  useResumeStore.getState().setHasDownloaded(true);
                }}>{t('sections.templates.export.downloadUnverified', 'Download unverified PDF')}</button>}
                <button type="button" className={RECOVERY_BUTTON_CLASS} disabled={isDownloading || isDownloadingDocx} onClick={() => void downloadImageOnlyPdf(pdfRecovery)}>{t('sections.templates.export.imageOnly', 'Download image-only PDF')}</button>
              </div>
              <p>{t('sections.templates.export.imageWarning', 'Image-only PDF — text cannot be selected; some systems may need OCR.')}</p>
            </div>
          )}
        </div>

        {/* Zoom Controls Overlay - hidden on mobile (auto-fit), shown on desktop on hover */}
        {showAdvancedFormatting && (
        <div className="hidden lg:flex absolute top-24 end-4 lg:end-6 z-30 flex-col gap-2 bg-white/70 dark:bg-black/70 backdrop-blur-md p-1.5 rounded-lg border border-gray-300/50 dark:border-white/10 shadow-xl lg:opacity-0 lg:hover:opacity-100 lg:group-hover:opacity-100 transition-opacity duration-300">
          <button
            type="button"
            onClick={handleZoomIn}
            className="p-2 text-gray-500 hover:text-gray-900 hover:bg-gray-200 dark:text-white/80 dark:hover:text-white dark:hover:bg-white/10 rounded-md transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.96]"
            title={t('common.zoomIn', 'Zoom In')}
            aria-label={t('common.zoomIn', 'Zoom In')}
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleZoomOut}
            className="p-2 text-gray-500 hover:text-gray-900 hover:bg-gray-200 dark:text-white/80 dark:hover:text-white dark:hover:bg-white/10 rounded-md transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.96]"
            title={t('common.zoomOut', 'Zoom Out')}
            aria-label={t('common.zoomOut', 'Zoom Out')}
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <div className="h-px bg-gray-300 dark:bg-white/10 my-0.5" />
          <button
            type="button"
            onClick={handleResetZoom}
            className="p-2 text-gray-500 hover:text-gray-900 hover:bg-gray-200 dark:text-white/80 dark:hover:text-white dark:hover:bg-white/10 rounded-md transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.96]"
            title={t('common.resetZoom', 'Reset Zoom')}
            aria-label={t('common.resetZoom', 'Reset Zoom')}
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
        )}


        {/* No Resume Warning */}
        {!hasRealResume && (
          <div className="mx-4 mt-4 flex items-center gap-2 p-3 bg-amber-500/10 border border-amber-500/20 rounded-lg relative z-10">
            <AlertCircle className="w-5 h-5 text-amber-400" />
            <p className="text-sm text-amber-400">
              {t('sections.templates.noResumeWarning', 'This is a preview. Upload your resume to see your data.')}
            </p>
          </div>
        )}

        {/* Preview Area with Formatting Panel */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden bg-gradient-to-br from-emerald-50/50 to-emerald-100/30 dark:from-emerald-950/60 dark:to-emerald-900/35">

          {/* Formatting Panel - Left Side */}
          {showAdvancedFormatting && (
          <div className="hidden lg:block flex-shrink-0 p-3 overflow-y-auto">
            <FormattingPanel />
          </div>
          )}

          {/* Resume Preview - Right Side - Fit on screen, use zoom controls */}
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-2 md:p-6">
            <div className="w-full flex justify-center pb-32 md:pb-20 pt-4">
              {/* Dynamic Scale Wrapper - centered and fit to viewport */}
              <div
                dir={contentDirection}
                className="relative mx-auto origin-top overflow-visible rounded-xl bg-white shadow-2xl ring-1 ring-emerald-700/25 transition-transform duration-300 ease-out dark:ring-emerald-400/35"
                style={{
                  transform: `scale(${scale})`,
                  width: '210mm',
                  // Container takes scaled width to prevent clipping
                  marginBottom: `calc((1 - ${scale}) * -50%)`,
                }}
              >
                {/* Page Break Indicators Overlay */}
                {showAdvancedFormatting && displayOptions.showPageBreaks && (
                  <PageBreakOverlay contentHeight={A4_PAGE_HEIGHT_PX * 2} />
                )}
                <TemplateRenderer
                  template={selectedTemplate}
                  userData={displayData as unknown as Record<string, unknown>}
                  contentDirection={contentDirection}
                />
              </div>
            </div>

            {/* Draggable Template Selector - via Portal */}
            {createPortal(
              <div
                className={cn(
                  "fixed z-50 flex justify-center",
                  // Keep labels opaque while the desktop selector is draggable.
                  "md:cursor-grab",
                  isDragging && "md:cursor-grabbing",
                )}
                style={{
                  bottom: `calc(max(24px, env(safe-area-inset-bottom, 0px) + 8px) - ${barPosition.y}px)`,
                  left: `calc(50% + ${barPosition.x}px)`,
                  transform: 'translateX(-50%)',
                  maxWidth: 'calc(100vw - 16px)',
                }}
              >
                <div className="flex items-center gap-1 px-2 py-2 neu-card rounded-full max-w-full no-scrollbar overflow-x-auto shadow-2xl">
                  {/* Drag Handle - hidden on mobile for space */}
                  <button
                    type="button"
                    aria-label={t('templates.dragHandle', 'Drag to reposition, or use arrow keys')}
                    className="hidden md:block p-2 text-gray-400 hover:text-gray-900 dark:text-white/50 dark:hover:text-white cursor-grab active:cursor-grabbing touch-none shrink-0"
                    onMouseDown={handleDragStart}
                    onTouchStart={handleDragStart}
                    onKeyDown={handleDragHandleKeyDown}
                  >
                    <GripHorizontal className="w-4 h-4" />
                  </button>

                  {/* Template Pills */}
                  {activeTemplates.map((template) => {
                    const isSelected = selectedTemplate.id === template.id;
                    return (
                      <button
                        type="button"
                        key={template.id}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectTemplate(template)}
                        className={cn(
                          "flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform,scale] duration-200 shrink-0",
                          isSelected
                            ? "border border-emerald-700 bg-emerald-700 text-white shadow-md dark:border-emerald-500 dark:bg-emerald-600"
                            : "text-gray-600 hover:text-gray-900 hover:bg-black/5 dark:text-white/70 dark:hover:text-white dark:hover:bg-white/10 btn-spring"
                        )}
                      >
                        {isSelected && <Check className="w-3 h-3" />}
                        {templateName(template.id)}
                      </button>
                    );
                  })}
                </div>
              </div>,
              document.body
            )}
          </div>
        </div>



        {/* PDF Generation Loading Overlay - Full Screen via Portal */}
        {isDownloading && createPortal(
          <div className="fixed bottom-6 end-6 z-[100] animate-in slide-in-from-bottom-4 fade-in duration-200 ease-out">
            <LoadingMessages type="pdf" estimatedTime={2000} />
          </div>,
          document.body
        )}
      </GlassCard>

      {/* Manual Data Editor Modal */}
      <ManualDataEditor
        isOpen={isEditorOpen}
        onClose={() => setIsEditorOpen(false)}
      />

      {/* Resume Diff View Modal */}
      {isCompareOpen && (
        <Suspense fallback={null}>
          <ResumeDiffView
            isOpen={isCompareOpen}
            onClose={() => setIsCompareOpen(false)}
            optimizations={optimizations}
          />
        </Suspense>
      )}

      {/* Guest-preview export/save gate — the applied optimizations came from
          a free preview run; exporting/saving them requires one charged
          re-run first. */}
      <ConfirmActionModal
        isOpen={pendingExportAction !== null}
        onClose={() => setPendingExportAction(null)}
        onConfirm={handleConfirmReoptimizeAndExport}
        feature="optimize"
        isLoading={isReoptimizing}
      />
      {pendingLegacyReview && (
        <div role="dialog" aria-modal="true" aria-label={t('sections.templates.export.legacyTitle', 'Review current document')}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4">
          <div className="max-w-md rounded-xl bg-white p-6 text-gray-900 shadow-xl dark:bg-gray-900 dark:text-white">
            <h2 className="text-lg font-semibold">{t('sections.templates.export.legacyTitle', 'Review current document')}</h2>
            <p className="mt-2 text-sm">{t('sections.templates.export.legacyBody', 'The original resume is unavailable. Check the entire visible document before downloading.')}</p>
            <div className="mt-5 flex gap-3">
              <button type="button" onClick={() => setPendingLegacyReview(null)} className="rounded-lg border px-4 py-2">
                {t('common.cancel', 'Cancel')}
              </button>
              <button type="button" onClick={() => {
                const confirmation = { documentFingerprint: pendingLegacyReview.documentFingerprint, confirmedAt: new Date().toISOString() };
                setLegacyConfirmation(confirmation);
                setPendingLegacyReview(null);
                void reviewAndDownload(pendingLegacyReview.action, confirmation);
              }} className="rounded-lg bg-emerald-600 px-4 py-2 text-white">
                {t('sections.templates.export.legacyConfirm', 'I reviewed this document')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div >
  );
}

/**
 * Keyword Bolding Toggle Component
 * Separated to avoid React Hooks rules violations (hooks can't be conditional)
 */
function KeywordBoldingToggle() {
  const { t } = useTranslation();
  const hasKeywords = useResumeStore(state => state.optimizationMetrics.jdKeywords.length > 0);
  const boldKeywords = useResumeStore(state => state.displayOptions.boldKeywords);

  if (!hasKeywords) {
    return null;
  }

  return (
    <label htmlFor="bold-keywords-toggle" className="flex items-center gap-2 px-1 cursor-pointer select-none">
      <input
        type="checkbox"
        id="bold-keywords-toggle"
        checked={boldKeywords}
        onChange={(e) => {
          useResumeStore.getState().setDisplayOptions({ boldKeywords: e.target.checked });
        }}
        className="w-4 h-4 shrink-0 text-emerald-600 bg-gray-200/50 dark:bg-white/10 border-gray-300 dark:border-white/30 rounded focus:ring-emerald-500 focus:ring-offset-0 focus:ring-2 cursor-pointer"
      />
      <span className="text-xs sm:text-sm text-gray-700 dark:text-white/80">
        {t('sections.templates.boldKeywords', 'Bold important keywords in DOCX exports')}
      </span>
    </label>
  );
}
