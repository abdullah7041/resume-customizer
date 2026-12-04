import { privateStorage } from '@/lib/auth/privateSession';
import { useState, useCallback, useRef, useEffect } from 'react';
import { startFunnelAttempt } from '@/services/productAnalytics';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, FileText } from 'lucide-react';
import UploadCard, { isDocumentFile, isPlainTextFile, MAX_SIZE_BYTES } from '../ui/UploadCard';
import { isAuthRequiredError, parseResume } from '../../services/api.js';
import { AppError } from '../../services/supabase.js';
import { useResumeStore } from '../../lib/stores/resumeStore';
import { analytics } from '../../services/analytics';
import type { ResumeSchema } from '../../types/resume';
import { ParsingWarningsBanner } from '../ui/ParsingWarningsBanner';
import { findSavedResume, MAX_RESUME_LIBRARY_SIZE, useResumeLibraryStore } from '@/lib/resumeLibrary';

interface Toast {
    type: 'success' | 'warning' | 'danger' | 'info';
    title: string;
    description?: string;
}

interface ResumeDocument {
    file?: File | null;
    fileName?: string;
    plainText?: string;
}

interface ParsedResumeResult {
    data?: ResumeSchema;
    plainText?: string;
    [key: string]: unknown;
}

interface UploadSectionProps {
    parseNotificationsHandled?: boolean;
    isGuestMode?: boolean;
    onParseResume: (resumeInput: { file?: File; plainText?: string }, signal?: AbortSignal, onStage?: (stage: 'reading' | 'preparing') => void) => Promise<ParsedResumeResult>;
    onActivateResume?: (id: string) => void;
    onBeforeParseResume?: () => void;
    onContinue?: () => void;
    onPendingInputChange?: (pending: boolean) => void;
    resumeDocument: ResumeDocument | null;
    onToast: (toast: Toast) => void;
    onClear: () => void;
}

export default function UploadSection({
    parseNotificationsHandled = false,
    isGuestMode = false,
    onParseResume,
    onActivateResume,
    onBeforeParseResume,
    onContinue,
    onPendingInputChange,
    resumeDocument,
    onToast,
    onClear,
}: UploadSectionProps) {
    const { t, i18n } = useTranslation();
    const [file, setFile] = useState<File | null>(null);
    const [batchFiles, setBatchFiles] = useState<File[]>([]);
    const [batchRows, setBatchRows] = useState<Array<{ name: string; state: 'pending' | 'reading' | 'saved' | 'failed' | 'skipped'; message?: string }>>([]);
    const batchRunning = useRef(false);
    const [status, setStatus] = useState<'idle' | 'uploading' | 'parsing' | 'success' | 'error'>('idle');
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [pastedText, setPastedText] = useState(() => {
        try { return privateStorage.getItem('watheq:pasteDraft') || ''; } catch { return ''; }
    });
    const [editingResumeId, setEditingResumeId] = useState<string | null>(null);
    // Ref for tracking active parse request to support cancellation
    const parseRequestActive = useRef(false);
    const abortControllerRef = useRef<AbortController | null>(null);
    const userCancelled = useRef(new WeakSet<AbortController>());
    useEffect(() => () => abortControllerRef.current?.abort(), []);

    useEffect(() => {
        onPendingInputChange?.(Boolean(file || pastedText.trim() || batchFiles.length));
        return () => onPendingInputChange?.(false);
    }, [file, pastedText, batchFiles.length, onPendingInputChange]);

    // Get store actions
    const { setOriginalResume, setParsedResumeText, clearAll, resetForNewUpload, isSaudiNational, setSaudiNational } = useResumeStore();
    const libraryEntries = useResumeLibraryStore((state) => state.entries);
    const activeResumeId = useResumeLibraryStore((state) => state.activeResumeId);
    const renameResume = useResumeLibraryStore((state) => state.renameResume);
    const removeResume = useResumeLibraryStore((state) => state.removeResume);

    const handleFileSelect = useCallback((selectedFile: File) => {
        setBatchFiles([]);
        setBatchRows([]);
        setFile(selectedFile);
        setPastedText('');
        privateStorage.removeItem('watheq:pasteDraft');
        setError(null);
        setStatus('idle');
    }, []);

    const handleFileClear = useCallback(() => {
        if (batchRunning.current) return;
        const pendingInput = Boolean(file || pastedText || batchFiles.length);
        setBatchFiles([]);
        setBatchRows([]);
        setFile(null);
        setPastedText('');
        privateStorage.removeItem('watheq:pasteDraft');
        setError(null);
        setStatus('idle');
        setProgress(0);
        if (pendingInput) return;
        if (activeResumeId && resumeDocument?.plainText) {
            void removeResume(activeResumeId);
            return;
        }
        // Clear unsaved input and legacy state.
        clearAll();
        onClear();
    }, [activeResumeId, batchFiles.length, clearAll, file, onClear, pastedText, removeResume, resumeDocument?.plainText]);

    const handleTextChange = useCallback((text: string) => {
        setBatchFiles([]);
        setBatchRows([]);
        setPastedText(text);
        try { privateStorage.setItem('watheq:pasteDraft', text); }
        catch { onToast({ type: 'warning', title: t('upload.draftSaveFailed', 'Your draft could not be saved. Keep a copy before leaving this page.') }); }
        setFile(null);
        setError(null);
        setStatus('idle');
    }, [onToast, t]);

    const handleValidationError = useCallback((err: AppError) => {
        setError(err.message);
        onToast({
            type: 'warning',
            title: err.message,
            description: err.hint,
        });
        startFunnelAttempt('cv_import_finished', i18n?.language, 'isolated')('invalid_input');
    }, [i18n?.language, onToast]);

    const handleCancel = useCallback(() => {
        const controller = abortControllerRef.current;
        if (controller) userCancelled.current.add(controller);
        if (batchRunning.current) {
            controller?.abort();
            return;
        }
        if (status === 'uploading' || status === 'parsing') {
            // Abort the fetch request
            if (abortControllerRef.current) {
                abortControllerRef.current.abort();
                abortControllerRef.current = null;
            }

            parseRequestActive.current = false;
            setStatus('idle');
            setProgress(0);
            onToast({
                type: 'info',
                title: 'Upload cancelled',
            });
        }
    }, [status, onToast]);

    const handleBatchImport = async (selectedFiles: File[]) => {
        if (batchRunning.current) return;
        batchRunning.current = true;
        const controller = new AbortController();
        abortControllerRef.current = controller;
        setBatchFiles(selectedFiles);
        const rows = selectedFiles.map(selected => ({ name: selected.name, state: 'pending' as 'pending' | 'reading' | 'saved' | 'failed' | 'skipped', message: '' }));
        const update = () => setBatchRows(rows.map(row => ({ ...row })));
        let authStopped = false;
        setStatus('parsing');
        setError(null);
        try {
            for (let index = 0; index < selectedFiles.length; index += 1) {
                const selected = selectedFiles[index];
                const row = rows[index];
                if (controller.signal.aborted || authStopped || useResumeLibraryStore.getState().entries.length >= MAX_RESUME_LIBRARY_SIZE) {
                    row.state = 'skipped';
                    row.message = controller.signal.aborted ? t('upload.batch.cancelled', 'Cancelled')
                        : authStopped ? t('toasts.signInRequiredDesc', 'Please sign in to securely process your resume.')
                            : t('upload.library.limitDescription', 'Remove one of your five saved resumes before adding another.');
                    update();
                    continue;
                }
                const finishImport = startFunnelAttempt('cv_import_finished', i18n?.language, 'isolated');
                row.state = 'reading';
                update();
                try {
                    if (!isDocumentFile(selected) && !isPlainTextFile(selected)) throw Object.assign(new Error(t('upload.errors.unsupportedType', 'Only PDF, DOCX, TXT, or Markdown resumes are supported.')), { code: 'file/unsupported-type', status: 415 });
                    if (selected.size > MAX_SIZE_BYTES) throw Object.assign(new Error(t('upload.errors.tooLarge', 'File must be 5MB or smaller.')), { code: 'file/too-large', status: 413 });
                    const result = await parseResume(selected, {
                        signal: controller.signal,
                        guestPreview: isGuestMode,
                        findSavedResume,
                        onStage: (stage) => {
                            setStatus(stage === 'reading' ? 'uploading' : 'parsing');
                            row.message = t(stage === 'reading' ? 'upload.card.reading' : 'upload.card.preparing', stage === 'reading' ? 'Reading file' : 'Preparing resume');
                            update();
                        },
                        onOcrFallback: () => {
                            row.message = isGuestMode
                                ? t('upload.batch.ocrGuest', 'Paste text or sign in to read scanned documents.')
                                : t('upload.batch.ocr', 'Reading scanned document; this may take a little longer.');
                            update();
                        },
                    });
                    if (controller.signal.aborted) { if (userCancelled.current.has(controller)) finishImport('cancelled'); row.state = 'skipped'; row.message = t('upload.batch.cancelled', 'Cancelled'); update(); continue; }
                    const data = result?.data ?? result;
                    if (!data?.basics || typeof result?.plainText !== 'string' || !result.plainText.trim()) throw Object.assign(new Error(t('upload.batch.empty', 'No readable resume was returned.')), { code: 'resume/unreadable-file', status: 422 });
                    await useResumeLibraryStore.getState().saveResume({ parsedResume: data, plainText: result.plainText, sourceFileName: selected.name }, { activate: false });
                    row.state = 'saved';
                    row.message = t('upload.batch.saved', 'Saved to your library');
                    finishImport();
                } catch (failure) {
                    row.state = controller.signal.aborted ? 'skipped' : 'failed';
                    authStopped = isAuthRequiredError(failure);
                    const status = (failure as { status?: number } | null)?.status;
                    if (controller.signal.aborted) {
                        if (userCancelled.current.has(controller)) finishImport('cancelled');
                    } else {
                        finishImport(authStopped ? 'auth_required'
                            : status === 413 || status === 415 ? 'invalid_input' : status === 422 ? 'unreadable' : 'import_failed');
                    }
                    row.message = controller.signal.aborted ? t('upload.batch.cancelled', 'Cancelled')
                        : authStopped ? t('toasts.signInRequiredDesc', 'Please sign in to securely process your resume.')
                            : failure instanceof Error ? failure.message : t('upload.batch.failed', 'Could not import this resume.');
                }
                setProgress(Math.round((index + 1) / selectedFiles.length * 100));
                update();
            }
        } finally {
            batchRunning.current = false;
            abortControllerRef.current = null;
            setStatus('idle');
            setProgress(0);
            setBatchFiles([]);
            const saved = rows.filter(row => row.state === 'saved').length;
            const failed = rows.filter(row => row.state === 'failed').length;
            const skipped = rows.filter(row => row.state === 'skipped').length;
            if (failed || skipped) onToast({ type: 'warning', title: t('upload.batch.complete', 'Resume import complete'),
                description: t('upload.batch.summary', '{{saved}} saved, {{failed}} failed, {{skipped}} skipped.', { saved, failed, skipped }) });
        }
    };

    const handleSubmit = useCallback(async (selectedFile?: File) => {
        if (parseRequestActive.current || batchRunning.current) return;
        const inputFile = selectedFile ?? file;
        if (!inputFile && !pastedText) {
            onToast({
                type: 'warning',
                title: 'No resume provided',
                description: 'Please upload a file or paste text',
            });
            return;
        }
        if (libraryEntries.length >= MAX_RESUME_LIBRARY_SIZE) {
            setStatus('error');
            setError(t('upload.library.limitDescription', 'Remove one of your five saved resumes before adding another.'));
            onToast({
                type: 'warning',
                title: t('upload.library.limitTitle', 'Resume library is full'),
                description: t('upload.library.limitDescription', 'Remove one of your five saved resumes before adding another.'),
            });
            startFunnelAttempt('cv_import_finished', i18n?.language, 'isolated')('library_full');
            return;
        }

        const startTime = performance.now();
        const fileType = inputFile?.type || 'text/plain';
        const controller = new AbortController();
        const finishImport = startFunnelAttempt('cv_import_finished', i18n?.language, 'new');
        controller.signal.addEventListener('abort', () => {
            if (userCancelled.current.has(controller)) finishImport('cancelled');
        }, { once: true });

        // Track upload started
        analytics.track('resume_upload_started', { file_type: fileType });

        try {
            parseRequestActive.current = true;

            // Create new AbortController for this upload
            abortControllerRef.current = controller;
            const signal = controller.signal;

            // Preserve the active resume's export context before clearing its store state.
            onBeforeParseResume?.();

            setStatus('uploading');
            setProgress(30);

            const input = inputFile ? { file: inputFile } : { plainText: pastedText };

            setStatus('parsing');
            setProgress(60);

            const result = await onParseResume(input, signal, stage => {
                if (signal.aborted) return;
                setStatus(stage === 'reading' ? 'uploading' : 'parsing');
                setProgress(stage === 'reading' ? 30 : 60);
            });

            // Check if request was cancelled
            if (!parseRequestActive.current || signal.aborted) {
                return;
            }

            if (!result || !(result.data || result)?.basics) throw new Error(t('upload.batch.empty', 'No readable resume was returned.'));
            setProgress(100);
            setStatus('success');

            // Save to store if we got parsed data
            if (result) {
                // Handle different response structures
                const parsedResume = result.data || result;

                // CRITICAL FIX: Ensure rawText is always a string, never an object
                // This prevents [object Object] being passed to setParsedResumeText
                const plainTextValue = result.plainText;
                const rawText = typeof plainTextValue === 'string' && plainTextValue.length > 0
                    ? plainTextValue
                    : (pastedText || '');

                // Save to store
                if (parsedResume && typeof parsedResume === 'object' && 'basics' in parsedResume) {
                    const resumeData = parsedResume as ResumeSchema;
                    resetForNewUpload();
                    setOriginalResume(resumeData);
                }

                if (rawText && typeof rawText === 'string') {
                    setParsedResumeText(rawText);
                } else {
                    console.warn('[Upload] Warning: No valid rawText to save.', {
                        valueType: typeof plainTextValue,
                        hasValue: plainTextValue !== null && plainTextValue !== undefined,
                        keys: plainTextValue && typeof plainTextValue === 'object'
                            ? Object.keys(plainTextValue as Record<string, unknown>).slice(0, 10)
                            : [],
                    });
                }
            }

            // Track successful upload
            const parseTime = performance.now() - startTime;
            analytics.trackUpload(fileType, true, parseTime);
            setPastedText('');
            setFile(null);
            privateStorage.removeItem('watheq:pasteDraft');
            finishImport();
            return true;
        } catch (err) {
            // Handle user-initiated cancellation silently
            if (controller.signal.aborted || (err as { cancelled?: boolean } | null)?.cancelled) {
                return;
            }

            if (!parseRequestActive.current) return;

            if (isAuthRequiredError(err)) {
                finishImport('auth_required');
                const authRequiredTitle = t('toasts.signInRequired', 'Sign in required');
                const authRequiredMessage = t(
                    'toasts.signInRequiredDesc',
                    'Please sign in to securely process your resume.'
                );
                setStatus('error');
                setProgress(0);
                setError(authRequiredMessage);
                if (!parseNotificationsHandled) onToast({
                    type: 'warning',
                    title: authRequiredTitle,
                    description: authRequiredMessage,
                });
                return;
            }

            setStatus('error');
            setProgress(0);

            // 422 = no selectable text (scanned/image-only or unsupported font encoding).
            // Surface a clear, localized instruction instead of the raw server string —
            // we do NOT support OCR, so the user must paste text or use a text-based file.
            const errStatus = (err as Error & { status?: number })?.status;
            const isUnreadable = errStatus === 422;
            const message = isUnreadable
                ? t('upload.errors.unreadable', "We couldn't read selectable text from that file.")
                : (err instanceof Error ? err.message : 'Failed to parse resume');
            const description = isUnreadable
                ? t('upload.errors.unreadableHint', "Upload a text-based PDF/DOCX, TXT, or Markdown file, or paste your resume text. Scanned or image-only files aren't supported yet.")
                : message;
            setError(message);

            // Track failed upload
            analytics.trackUpload(fileType, false, undefined, message);
            finishImport(isUnreadable ? 'unreadable' : errStatus === 413 || errStatus === 415 ? 'invalid_input' : 'import_failed');

            if (!parseNotificationsHandled) onToast({
                type: 'danger',
                title: isUnreadable
                    ? t('upload.errors.unreadable', "We couldn't read selectable text from that file.")
                    : 'Parse failed',
                description,
            });
        } finally {
            if (abortControllerRef.current === controller) {
                parseRequestActive.current = false;
                abortControllerRef.current = null;
            }
        }
    }, [file, i18n?.language, libraryEntries.length, onBeforeParseResume, onParseResume, onToast, parseNotificationsHandled, pastedText, resetForNewUpload, setOriginalResume, setParsedResumeText, t]);

    const fileName = batchFiles.length ? batchFiles.map(selected => selected.name).join(', ') : file?.name || resumeDocument?.fileName || '';
    const disabled = !file && !pastedText && !resumeDocument?.plainText;

    // Resume is saved only if we have a successful new upload OR we have an existing document and haven't selected a new file
    const isSaved = !batchFiles.length && !pastedText.trim() && !file && (status === 'success' || !!resumeDocument?.fileName);

    return (
        <form id="resume-upload-form" data-tour="upload" className="space-y-6" onSubmit={async event => {
            event.preventDefault();
            if (file || pastedText.trim()) {
                if (!await handleSubmit()) return;
            } else if (!resumeDocument?.plainText) return;
            onContinue?.();
        }}>
            {/* Validation Warnings — rendered from store via shared banner component */}
            <ParsingWarningsBanner className="mb-4" />

            {libraryEntries.length > 0 && (
                <section className="rounded-2xl border border-emerald-900/10 bg-white/70 p-4 shadow-sm dark:border-white/10 dark:bg-white/[0.04]" aria-labelledby="resume-library-title">
                    <details className="group" open={!activeResumeId || undefined}>
                        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 [&::-webkit-details-marker]:hidden">
                            <span>
                                <span id="resume-library-title" className="block font-semibold text-gray-900 dark:text-white">
                                    {t('upload.library.manage', 'Manage saved resumes')}
                                </span>
                                <span className="block text-xs text-gray-600 dark:text-emerald-100/70">
                                    {t('upload.library.count', '{{count}} of {{max}} saved on this device', { count: libraryEntries.length, max: MAX_RESUME_LIBRARY_SIZE })}
                                </span>
                            </span>
                            <ChevronDown className="h-5 w-5 shrink-0 text-ink-muted transition-transform group-open:rotate-180" aria-hidden="true" />
                        </summary>
                        <div className="mt-3 grid gap-2">
                            {libraryEntries.map((entry) => {
                                const active = entry.id === activeResumeId;
                                return (
                                    <div key={entry.id} className={`flex flex-col gap-2 rounded-xl border p-3 sm:flex-row sm:items-center ${active ? 'border-emerald-500/50 bg-emerald-50/80 dark:bg-emerald-500/10' : 'border-gray-200 bg-white/70 dark:border-white/10 dark:bg-black/20'}`}>
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-start gap-3">
                                                <FileText aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 text-ink-accent" />
                                                <div className="min-w-0">
                                                    <p className="break-words font-semibold text-ink">{entry.name}</p>
                                                    <p className="mt-1 text-sm text-ink-muted">{entry.parsedResume.basics?.name}</p>
                                                    {entry.parsedResume.basics?.label && <p className="mt-1 text-sm text-ink-soft">{entry.parsedResume.basics.label}</p>}
                                                </div>
                                            </div>
                                            {editingResumeId === entry.id ? <input
                                                key={`${entry.id}:${entry.name}`}
                                                defaultValue={entry.name}
                                                maxLength={80}
                                                aria-label={t('upload.library.nameLabel', 'Resume name')}
                                                autoFocus
                                                onBlur={(event) => { void renameResume(entry.id, event.target.value); setEditingResumeId(null); }}
                                                className="min-h-11 w-full rounded-lg border border-line bg-surface px-3 py-2 text-base font-medium text-ink outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 sm:text-sm"
                                            /> : <button type="button" disabled={status === 'uploading' || status === 'parsing'} onClick={() => setEditingResumeId(entry.id)}
                                                aria-label={t('upload.library.rename', 'Rename {{name}}', { name: entry.name })}
                                                className="mt-1 min-h-11 rounded-lg px-2 text-sm text-ink-muted hover:bg-ink/5">{t('upload.library.renameButton', 'Rename')}</button>}
                                        </div>
                                        <div className="flex gap-2">
                                            <button type="button" aria-pressed={active} disabled={active || status === 'uploading' || status === 'parsing'}
                                                aria-label={t('upload.library.useNamed', 'Use {{name}}', { name: entry.name })}
                                                onClick={() => onActivateResume ? onActivateResume(entry.id) : useResumeLibraryStore.getState().activateResume(entry.id)}
                                                className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-semibold text-white transition-[background-color,scale] hover:bg-emerald-800 active:scale-[0.96] disabled:cursor-default disabled:bg-emerald-100 disabled:text-emerald-900 dark:bg-emerald-500 dark:text-emerald-950 dark:hover:bg-emerald-400 dark:disabled:bg-emerald-400/20 dark:disabled:text-emerald-100">
                                                {active && <Check className="h-4 w-4" aria-hidden="true" />}
                                                {active ? t('upload.library.active', 'Active') : t('upload.library.use', 'Use resume')}
                                            </button>
                                            <button
                                                type="button"
                                                disabled={status === 'uploading' || status === 'parsing'}
                                                onClick={() => void removeResume(entry.id)}
                                                aria-label={t('upload.library.remove', 'Remove {{name}}', { name: entry.name })}
                                                className="min-h-11 rounded-lg px-3 text-sm font-medium text-red-700 transition-[background-color,scale] hover:bg-red-50 active:scale-[0.96] dark:text-red-300 dark:hover:bg-red-500/10"
                                            >
                                                {t('common.remove', 'Remove')}
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </details>
                </section>
            )}

            <UploadCard
                autoProcess
                onFilesSelect={(files: File[]) => {
                    if (batchRunning.current || parseRequestActive.current) return;
                    setBatchRows(files.map(selected => ({ name: selected.name, state: 'pending' })));
                    setFile(null); setPastedText(''); setStatus('idle'); setError(null);
                    void handleBatchImport(files);
                }}
                submitLabel={batchFiles.length ? t('upload.batch.import', 'Import selected resumes') : undefined}
                fileName={fileName}
                pastedText={pastedText}
                onFileSelect={(selected: File) => { handleFileSelect(selected); void handleSubmit(selected); }}
                onFileClear={handleFileClear}
                onSubmit={() => void handleSubmit()}
                status={status}
                progress={progress}
                error={error}
                disabled={batchFiles.length ? false : disabled}
                onValidationError={handleValidationError}
                onTextChange={handleTextChange}
                isSaved={isSaved}
                onCancel={handleCancel}
                isSaudiNational={isSaudiNational}
                onSaudiNationalChange={setSaudiNational}
            />
            {batchRows.length > 0 && <ul aria-live="polite" className="space-y-2 rounded-xl border border-line bg-surface p-4 text-sm text-ink">
                {batchRows.map((row, index) => <li key={index} className="break-words">
                    <span className="font-semibold">{row.name}</span> · {row.message || t(`upload.batch.${row.state}`, row.state === 'reading' ? 'Reading…' : 'Waiting')}
                </li>)}
            </ul>}
        </form>
    );
}
