// src/__tests__/TemplatesSection.test.jsx
// Tests for TemplatesSection component - template gallery with floating selector

import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import TemplateGallery from '../components/sections/TemplatesSection';
import { DirectionProvider } from '../components/providers/DirectionProvider';
import { exportResumeAsDocx } from '../services/exportDocx';
import * as Sentry from '@sentry/react';
import { saveAs } from 'file-saver';
import { analytics } from '../services/analytics';
import { toCanvas } from 'html-to-image';
import { jsPDF } from 'jspdf';
import { useResumeStore } from '../lib/stores/resumeStore';
import { checkPdfBlob } from '../lib/utils/pdfTextCheck';
import { getAuthHeaders } from '../services/api';

let mockContentLanguage = null;
let mockUiLanguage = 'en';
let mockHiddenPreviewText = '';

vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

// Mock dependencies
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key, fallback) => fallback || key,
        i18n: { language: mockUiLanguage, changeLanguage: vi.fn() },
    }),
}));

vi.mock('../lib/stores/resumeStore', () => {
    const storeState = {
        originalResume: null,
        parsedResumeText: null,
        optimizations: [],
        optimizationOrigin: null,
        optimizationMetrics: { jdKeywords: [] },
        showOptimized: false,
        getActiveResume: vi.fn(() => null),
        setSelectedTemplate: vi.fn(),
        displayOptions: { fontSize: 1, showPageBreaks: false, boldKeywords: false },
        setDisplayOptions: vi.fn(),
        setHasDownloaded: vi.fn(),
        contentLanguage: null,
        setContentLanguage: vi.fn(),
    };
    const useResumeStore = (selector) => selector ? selector(storeState) : storeState;
    useResumeStore.getState = () => storeState;
    // Test-only escape hatch — lets individual tests mutate the shared mock
    // store state (e.g. to simulate applied guest-preview optimizations)
    // without reimplementing a full Zustand mock.
    useResumeStore.__setMockState = (patch) => Object.assign(storeState, patch);
    return { useResumeStore };
});

vi.mock('../hooks/useResumeLanguage', () => ({
    useResumeLanguage: () => mockContentLanguage,
}));

vi.mock('../services/analytics', () => ({
    analytics: {
        trackTemplateSelected: vi.fn(),
        trackExport: vi.fn(),
        trackExportClicked: vi.fn(),
        trackExportSuccess: vi.fn(),
        trackExportFailed: vi.fn(),
    },
}));

vi.mock('file-saver', () => ({
    saveAs: vi.fn(),
}));

vi.mock('html-to-image', () => ({
    toCanvas: vi.fn(() => Promise.reject(new Error('canvas failed'))),
}));

vi.mock('jspdf', () => ({
    jsPDF: vi.fn(() => ({})),
}));

vi.mock('../lib/utils/pdfTextCheck', () => ({
    checkPdfBlob: vi.fn(() => Promise.resolve({ state: 'text_checked', missingFieldIds: [] })),
    expectedPdfText: vi.fn(() => ({ fields: [{ id: 'name', text: 'Sara Ahmed' }] })),
}));

vi.mock('../services/api', () => ({
    getAuthHeaders: vi.fn(() => Promise.resolve({ 'Content-Type': 'application/json', Authorization: 'Bearer test-token' })),
}));

vi.mock('../services/exportDocx', () => ({
    exportResumeAsDocx: vi.fn(() => Promise.resolve(new Blob(['docx content'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))),
}));

vi.mock('../components/Credits/ConfirmActionModal', () => ({
    ConfirmActionModal: ({ isOpen, onClose, onConfirm, isLoading }) => {
        if (!isOpen) return null;
        return (
            <div data-testid="confirm-reoptimize-modal">
                <button onClick={() => onConfirm()} disabled={isLoading}>Confirm</button>
                <button onClick={onClose}>Cancel</button>
            </div>
        );
    },
}));

// Mock TemplateRenderer to avoid heavy rendering
vi.mock('../components/templates/TemplateRenderer', () => ({
    default: ({ template, contentDirection, userData }) => (
        <div data-testid="template-renderer" data-resume-preview data-template-id={template.id} data-direction={contentDirection}>
            <span hidden>{mockHiddenPreviewText}</span>Template: {template.name} {userData?.basics?.name !== 'Your Name' && userData?.basics?.name} {userData?.basics?.name !== 'Your Name' && userData?.basics?.summary}
        </div>
    ),
}));

// Mock fetch for PDF generation (server-side Puppeteer)
globalThis.fetch = vi.fn(() =>
    Promise.resolve({
        ok: true,
        blob: () => Promise.resolve(new Blob(['pdf content'], { type: 'application/pdf' })),
    })
);

const createMatchMedia = () => {
    const listeners = new Set();
    return (query) => ({
        matches: query.includes('min-width: 768px'),
        media: query,
        onchange: null,
        addEventListener: (_event, listener) => {
            if (typeof listener === 'function') listeners.add(listener);
        },
        removeEventListener: (_event, listener) => {
            if (typeof listener === 'function') listeners.delete(listener);
        },
        addListener: (listener) => {
            if (typeof listener === 'function') listeners.add(listener);
        },
        removeListener: (listener) => {
            if (typeof listener === 'function') listeners.delete(listener);
        },
        dispatchEvent: (event) => {
            listeners.forEach((listener) => listener(event));
            return true;
        },
    });
};

const renderWithProviders = (ui) => {
    return render(<DirectionProvider>{ui}</DirectionProvider>);
};

const getPreviewScale = (element) => {
    const style = element?.getAttribute('style') ?? '';
    const match = style.match(/scale\(([\d.]+)\)/);
    return match ? Number(match[1]) : null;
};

beforeAll(() => {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: createMatchMedia(),
    });
});

beforeEach(() => {
    Sentry.captureException.mockClear();
    mockContentLanguage = null;
    mockUiLanguage = 'en';
    mockHiddenPreviewText = '';
    globalThis.fetch.mockClear();
    globalThis.fetch.mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(new Blob(['pdf content'], { type: 'application/pdf' })),
    });
    exportResumeAsDocx.mockClear();
    checkPdfBlob.mockResolvedValue({ state: 'text_checked', missingFieldIds: [] });
    getAuthHeaders.mockReset().mockResolvedValue({ Authorization: 'Bearer test-token' });
    useResumeStore.__setMockState({ originalResume: null, optimizations: [], optimizationOrigin: null, showOptimized: false, isSaudiNational: false, selectedTemplate: 'modern-professional', getActiveResume: () => null });
});

it.each(['success', 'failure'])('waits for the iOS PDF handoff before reporting %s', async outcome => {
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    let reader;
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function () { reader = this; });
    const click = vi.spyOn(window.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const markDownloaded = useResumeStore.getState().setHasDownloaded;
    markDownloaded.mockClear();
    try {
        renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'Synthetic Candidate' } }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Download PDF', exact: true }));
        await waitFor(() => expect(reader).toBeDefined());
        expect(markDownloaded).not.toHaveBeenCalled();

        await act(async () => {
            if (outcome === 'success') Object.defineProperty(reader, 'result', { value: 'data:application/pdf;base64,VGVzdA==' });
            reader.dispatchEvent(new ProgressEvent('loadend'));
        });

        if (outcome === 'success') {
            expect(click).toHaveBeenCalledOnce();
            expect(markDownloaded).toHaveBeenCalledExactlyOnceWith(true);
        } else {
            expect(click).not.toHaveBeenCalled();
            expect(markDownloaded).not.toHaveBeenCalled();
            expect(screen.getByRole('alert')).toHaveTextContent(/export failed/i);
        }
    } finally {
        ua.mockRestore();
        read.mockRestore();
        click.mockRestore();
    }
});

describe('Arabic PDF export notice', () => {
    it('ignores hidden Arabic text excluded from the PDF', () => {
        mockHiddenPreviewText = 'نورة';
        renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'Sara', summary: 'Engineer' } }} />);
        expect(screen.getByRole('status', { name: 'PDF compatibility' })).toBeEmptyDOMElement();
        expect(screen.getByRole('button', { name: 'Download PDF' })).not.toHaveAttribute('aria-describedby');
    });

    it('warns for an Arabic name in an English résumé', () => {
        renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'نورة', summary: 'Engineer' } }} />);
        for (const button of screen.getAllByRole('button', { name: 'Download PDF anyway' })) {
            expect(button).toHaveAccessibleDescription(expect.stringContaining('Some PDF readers'));
        }
    });

    it.each(['سَّل', 'Software engineer SQL مهندسة'])('warns for Arabic export text %s', summary => {
        mockContentLanguage = 'en';
        const { rerender } = renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'Sara', summary } }} />);
        expect(screen.getByRole('status', { name: 'PDF compatibility' })).toHaveTextContent('Some PDF readers may change the order');
        expect(screen.getAllByRole('button', { name: 'Download PDF anyway' })[0]).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Download DOCX' })).toBeEnabled();
        rerender(<DirectionProvider><TemplateGallery resumeData={{ basics: { name: 'Sara', summary: 'English only' } }} /></DirectionProvider>);
        expect(screen.getByRole('status', { name: 'PDF compatibility' })).toBeEmptyDOMElement();
        expect(screen.getByRole('button', { name: 'Download PDF' })).toBeEnabled();
    });

    it('uses exported content instead of the Arabic interface language', () => {
        mockUiLanguage = 'ar';
        renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'Sara', summary: 'Software engineer' } }} />);
        expect(screen.getByRole('status', { name: 'PDF compatibility' })).toBeEmptyDOMElement();
        expect(screen.getByRole('button', { name: 'Download PDF' })).toBeEnabled();
    });
});

describe('signed-out PDF downloads', () => {
    it.each(['reader_unavailable', 'reader_error', 'timeout'])('explains %s without claiming PDF text is missing', async reason => {
        checkPdfBlob.mockResolvedValueOnce({ state: 'unverified', reason, missingFieldIds: ['preview.0'] });
        renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'Noura Example', summary: 'Saudi analyst' }, work: [], education: [], skills: [], projects: [] }} />);
        fireEvent.click(screen.getAllByRole('button', { name: /^Download PDF/ })[0]);
        expect(await screen.findByRole('alert')).toHaveTextContent('PDF text verification is temporarily unavailable. Retry PDF or choose another export option.');
        expect(saveAs).not.toHaveBeenCalled();
        expect(analytics.trackExportFailed).toHaveBeenCalledWith('modern-professional', 'pdf_unverified', reason);
        expect(screen.getByRole('button', { name: 'Download unverified PDF' })).toBeInTheDocument();
    });

    const resume = { basics: { name: 'Sara Example', summary: 'مهندسة برمجيات' }, work: [], education: [], skills: [], projects: [] };
    it.each(['Software engineer', 'مهندسة برمجيات'])('downloads checked selectable PDF without a session for %s', async summary => {
        getAuthHeaders.mockRejectedValue(new Error('No session available'));
        renderWithProviders(<TemplateGallery resumeData={{ ...resume, basics: { ...resume.basics, summary } }} />);
        fireEvent.click(screen.getAllByRole('button', { name: /^Download PDF/ })[0]);
        await waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
        expect(getAuthHeaders).not.toHaveBeenCalled();
        expect(globalThis.fetch).toHaveBeenCalledWith('/.netlify/functions/generate-pdf', expect.objectContaining({ headers: { 'Content-Type': 'application/json', 'x-watheq-operation-id': expect.stringMatching(/^[a-f0-9-]{36}$/i) } }));
        expect(screen.queryByRole('button', { name: 'Sign in for selectable PDF' })).not.toBeInTheDocument();
    });

    it('downloads the reviewed Text PDF without consulting session state', async () => {
        getAuthHeaders.mockRejectedValue(new Error('Session expired'));
        checkPdfBlob.mockResolvedValueOnce({ state: 'unverified', missingFieldIds: ['name'] });
        renderWithProviders(<TemplateGallery resumeData={resume} />);
        fireEvent.click(screen.getAllByRole('button', { name: /^Download PDF/ })[0]);
        fireEvent.click(await screen.findByRole('button', { name: 'Review Text PDF' }));
        const review = await screen.findByRole('dialog', { name: 'Review Text PDF' });
        fireEvent.click(within(review).getByRole('button', { name: 'Download Text PDF' }));
        await waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
        expect(getAuthHeaders).not.toHaveBeenCalled();
        expect(JSON.parse(globalThis.fetch.mock.calls[1][1].body).format).toBe('text');
        expect(screen.queryByRole('dialog', { name: 'Review Text PDF' })).not.toBeInTheDocument();
    });

    it('bounds image preparation when animation frames never resume', async () => {
        globalThis.fetch.mockResolvedValueOnce({ ok: false, status: 503 });
        renderWithProviders(<TemplateGallery resumeData={resume} />);
        fireEvent.click(screen.getAllByRole('button', { name: /^Download PDF/ })[0]);
        const imageButton = await screen.findByRole('button', { name: 'Download image-only PDF' });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
        try {
            fireEvent.click(imageButton);
            await vi.waitFor(() => expect(frames).toHaveBeenCalled());
            await act(async () => { await vi.advanceTimersByTimeAsync(20_001); });
            expect(screen.getByRole('alert')).toHaveTextContent('bring this browser tab into focus');
            expect(document.querySelector('[data-pdf-capture-host]')).not.toBeInTheDocument();
            expect(imageButton).toBeEnabled();
        } finally {
            frames.mockRestore();
            vi.useRealTimers();
        }
    });
});

describe('Text PDF recovery review', () => {
    it('sends the captured styled Arabic document directly and downloads only after the text gate', async () => {
        const input = { basics: { name: 'Noura Example', label: 'Engineer', summary: 'لا تغيّر الحقائق. SQL 25% 2024 ٢٥٪ ٢٠٢٤' }, work: [], education: [], skills: [], projects: [] };
        renderWithProviders(<TemplateGallery resumeData={input} />);
        fireEvent.click(screen.getAllByRole('button', { name: /^Download PDF/ })[0]);
        await waitFor(() => expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), 'Noura_Example_Engineer.pdf'));
        const body = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
        expect(body.format).toBe('styled');
        expect(body.blocks.flatMap(block => block.runs.map(run => run.text)).join('')).toContain(input.basics.summary);
        expect(body.presentation).toHaveLength(body.blocks.length);
        expect(body.html).toBeUndefined();
        expect(checkPdfBlob).toHaveBeenCalled();
        expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Selectable text checked');
    });
    const resume = { basics: { name: 'Noura Example', label: 'Analyst', summary: 'Saudi analyst SQL 25%' }, work: [], education: [], skills: [], projects: [] };
    const setup = async () => {
        checkPdfBlob.mockResolvedValueOnce({ state: 'unverified', missingFieldIds: ['name'] });
        const view = renderWithProviders(<TemplateGallery resumeData={resume} />);
        fireEvent.click(screen.getAllByRole('button', { name: /^Download PDF/ })[0]);
        await screen.findByRole('button', { name: 'Review Text PDF' });
        return view;
    };
    const openReview = async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Review Text PDF' }));
        return screen.findByRole('dialog', { name: 'Review Text PDF' });
    };
    it('requires explicit plain review and checks the captured source before downloading -text.pdf', async () => {
        await setup();
        const reviewButton = screen.getByRole('button', { name: 'Review Text PDF' });
        reviewButton.focus();
        const dialog = await openReview();
        expect(dialog).toHaveTextContent('Saudi analyst SQL 25%');
        expect(dialog).toHaveTextContent('different plain layout');
        expect(saveAs).not.toHaveBeenCalled();
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: 'Download Text PDF' }));
        await waitFor(() => expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), 'Noura_Example_Analyst-text.pdf'));
        const body = JSON.parse(globalThis.fetch.mock.calls[1][1].body);
        expect(body).toMatchObject({ format: 'text', templateId: 'modern-professional', filename: 'Noura_Example_Analyst-text', blocks: [{ kind: 'body', runs: [{ text: 'Template: Riyadh — Professional Noura Example Saudi analyst SQL 25%' }] }] });
        expect(globalThis.fetch.mock.calls[1][1].headers).toEqual({ 'Content-Type': 'application/json' });
        expect(checkPdfBlob).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Text PDF — selectable text checked');
    });
    it('supports Escape and restores keyboard focus to the recovery review control', async () => {
        await setup();
        const button = screen.getByRole('button', { name: 'Review Text PDF' });
        button.focus();
        const dialog = await openReview();
        expect(dialog.contains(document.activeElement)).toBe(true);
        fireEvent.keyDown(document.activeElement, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(button).toHaveFocus();
        expect(saveAs).not.toHaveBeenCalled();
    });
    it('dismisses review when the candidate document changes', async () => {
        const view = await setup();
        await openReview();
        view.rerender(<DirectionProvider><TemplateGallery resumeData={{ ...resume, basics: { ...resume.basics, summary: 'Later private edit' } }} /></DirectionProvider>);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Review Text PDF' })).not.toBeInTheDocument();
        expect(saveAs).not.toHaveBeenCalled();
    });
    it('clears the recovery DOCX busy state on input change without downloading its stale result', async () => {
        globalThis.fetch.mockResolvedValueOnce({ ok: false, status: 503 });
        let releaseDocx;
        exportResumeAsDocx.mockImplementationOnce(() => new Promise(resolve => { releaseDocx = resolve; }));
        const view = renderWithProviders(<TemplateGallery resumeData={resume} />);
        fireEvent.click(screen.getAllByRole('button', { name: /^Download PDF/ })[0]);
        const recovery = await screen.findByRole('group', { name: 'PDF export options' });
        fireEvent.click(within(recovery).getByRole('button', { name: 'Download DOCX' }));
        await waitFor(() => expect(exportResumeAsDocx).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('button', { name: 'Generating...' })).toBeDisabled();
        view.rerender(<DirectionProvider><TemplateGallery resumeData={{ ...resume, basics: { ...resume.basics, summary: 'Later candidate edit' } }} /></DirectionProvider>);
        await act(async () => releaseDocx(new Blob(['stale DOCX'])));
        expect(saveAs).not.toHaveBeenCalled();
        expect(screen.queryByRole('group', { name: 'PDF export options' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Generating...' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Download DOCX' })).not.toBeDisabled();
    });
    it.each(['render', 'blob', 'check'])('ignores stale Text PDF during %s without download or status', async boundary => {
        const view = await setup();
        await openReview();
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        if (boundary === 'render') globalThis.fetch.mockImplementationOnce(() => pending);
        if (boundary === 'blob') globalThis.fetch.mockResolvedValueOnce({ ok: true, blob: () => pending });
        if (boundary === 'check') checkPdfBlob.mockImplementationOnce(() => pending);
        fireEvent.click(screen.getByRole('button', { name: 'Download Text PDF' }));
        await waitFor(() => {
            if (boundary === 'check') expect(checkPdfBlob).toHaveBeenCalledTimes(2);
            else expect(globalThis.fetch).toHaveBeenCalledTimes(2);
        });
        view.rerender(<DirectionProvider><TemplateGallery resumeData={{ ...resume, basics: { ...resume.basics, summary: 'Later edit' } }} /></DirectionProvider>);
        await act(async () => release(boundary === 'check' ? { state: 'text_checked', missingFieldIds: [] } : boundary === 'blob' ? new Blob(['pdf']) : { ok: true, blob: async () => new Blob(['pdf']) }));
        expect(saveAs).not.toHaveBeenCalled();
        expect(screen.queryByRole('status', { name: '' })).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    it('invalidates a reviewed snapshot when formatting changes', async () => {
        const view = await setup();
        await openReview();
        useResumeStore.__setMockState({ displayOptions: { fontSize: 2, showPageBreaks: false, boldKeywords: false } });
        view.rerender(<DirectionProvider><TemplateGallery resumeData={resume} /></DirectionProvider>);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        useResumeStore.__setMockState({ displayOptions: { fontSize: 1, showPageBreaks: false, boldKeywords: false } });
    });
    it.each(['nationality', 'keywords', 'evidence'])('dismisses review on changed %s export inputs even with unchanged visible props', async input => {
        const view = await setup();
        await openReview();
        if (input === 'nationality') useResumeStore.__setMockState({ isSaudiNational: true });
        if (input === 'keywords') useResumeStore.__setMockState({ optimizationMetrics: { jdKeywords: ['SQL'] } });
        if (input === 'evidence') useResumeStore.__setMockState({ optimizations: [{ sectionId: 'summary', applied: false }] });
        view.rerender(<DirectionProvider><TemplateGallery resumeData={resume} /></DirectionProvider>);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(saveAs).not.toHaveBeenCalled();
        useResumeStore.__setMockState({ isSaudiNational: false, optimizationMetrics: { jdKeywords: [] }, optimizations: [] });
    });
    it.each(['unsupported', 'empty', 'font', '429', '503', 'unverified'])('keeps recovery available after %s and never downloads', async failure => {
        await setup();
        await openReview();
        if (failure === 'unverified') checkPdfBlob.mockResolvedValueOnce({ state: 'unverified', missingFieldIds: ['name'] });
        else if (failure === 'empty') globalThis.fetch.mockResolvedValueOnce({ ok: true, blob: async () => new Blob([]) });
        else globalThis.fetch.mockResolvedValueOnce({ ok: false, status: failure === 'unsupported' ? 422 : failure === '429' ? 429 : 503, json: async () => ({ code: failure === 'font' ? 'pdf/text-font-unavailable' : 'pdf/text-unsupported' }) });
        fireEvent.click(screen.getByRole('button', { name: 'Download Text PDF' }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Download Text PDF' })).not.toBeDisabled());
        expect(saveAs).not.toHaveBeenCalled();
        expect(screen.queryByRole('status', { name: '' })).not.toBeInTheDocument();
        fireEvent.keyDown(document.activeElement, { key: 'Escape' });
        await waitFor(() => expect(screen.getByRole('button', { name: 'Retry PDF' })).toBeInTheDocument());
        expect(screen.getByRole('button', { name: 'Download image-only PDF' })).toBeInTheDocument();
    });
});

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe('TemplatesSection', () => {
    const setViewportWidth = (width) => {
        Object.defineProperty(window, 'innerWidth', {
            configurable: true,
            writable: true,
            value: width,
        });
        window.dispatchEvent(new Event('resize'));
    };

    describe('Rendering', () => {
        it('renders the template gallery with selected template name', () => {
            renderWithProviders(<TemplateGallery />);

            // The selected template name should be visible in the header
            expect(screen.getByRole('heading', { level: 3 })).toBeInTheDocument();
        });

        it('renders floating template selector pills', () => {
            renderWithProviders(<TemplateGallery />);

            // Find template pills in the floating selector (portaled to document.body)
            const allButtons = document.body.querySelectorAll('button');
            const templateButtons = Array.from(allButtons)
                .map(btn => btn.textContent?.trim())
                .filter(text => ['Riyadh — Professional', 'Khobar — Technical', 'Qiddiya — Classic'].includes(text || ''));

            expect(templateButtons).toContain('Riyadh — Professional');
            expect(templateButtons).toContain('Khobar — Technical');
            expect(templateButtons).toContain('Qiddiya — Classic');
        });

        it('renders template names in floating selector', () => {
            renderWithProviders(<TemplateGallery />);

            // Check for template names in the floating selector
            expect(screen.getAllByText('Riyadh — Professional').length).toBeGreaterThan(0);
            expect(screen.getAllByText('Khobar — Technical').length).toBeGreaterThan(0);
            expect(screen.getAllByText('Qiddiya — Classic').length).toBeGreaterThan(0);
        });

        it('renders Download PDF button', () => {
            renderWithProviders(<TemplateGallery />);

            expect(screen.getByText('Download PDF')).toBeInTheDocument();
        });

        it('renders direct DOCX download label', () => {
            renderWithProviders(<TemplateGallery />);

            expect(screen.getByText('Download DOCX')).toBeInTheDocument();
        });

        it('shows no resume warning when no data is provided', () => {
            renderWithProviders(<TemplateGallery />);

            expect(screen.getByText(/upload your resume/i)).toBeInTheDocument();
        });
    });

    describe('Template Selection', () => {
        it('first template is selected by default', () => {
            renderWithProviders(<TemplateGallery />);

            // The first template (Modern Professional) should be in the preview
            const renderers = screen.getAllByTestId('template-renderer');
            expect(renderers.length).toBeGreaterThan(0);
        });

        it('all template pills are rendered', () => {
            renderWithProviders(<TemplateGallery />);

            // Should show at least 3 templates in the floating selector
            expect(screen.getAllByText('Riyadh — Professional').length).toBeGreaterThan(0);
            expect(screen.getAllByText('Khobar — Technical').length).toBeGreaterThan(0);
            expect(screen.getAllByText('Qiddiya — Classic').length).toBeGreaterThan(0);
        });

        it('calls onSelectTemplate callback when template is selected', () => {
            const onSelectMock = vi.fn();
            renderWithProviders(<TemplateGallery onSelectTemplate={onSelectMock} />);

            // Find template buttons
            const allButtons = screen.getAllByRole('button');
            // Find a button that contains Khobar text
            const classicButtons = allButtons.filter(btn =>
                btn.textContent?.includes('Khobar — Technical')
            );

            if (classicButtons.length > 0) {
                fireEvent.click(classicButtons[0]);
                expect(onSelectMock).toHaveBeenCalled();
            }
        });
    });

    describe('Live Preview', () => {
        it('renders TemplateRenderer component', () => {
            renderWithProviders(<TemplateGallery />);

            // Single main preview renderer exists
            const renderers = screen.getAllByTestId('template-renderer');
            expect(renderers.length).toBeGreaterThan(0);
        });

        it('preview header shows selected template name', () => {
            renderWithProviders(<TemplateGallery />);

            // Check that h3 heading shows a template name
            const h3 = screen.getByRole('heading', { level: 3 });
            expect(h3.textContent).toContain('Riyadh — Professional');
        });

        it('uses RTL preview direction for mixed Arabic/English content', () => {
            mockContentLanguage = 'mixed';

            renderWithProviders(<TemplateGallery resumeData={{
                basics: { name: 'سارة الأحمد', label: 'Product Manager' },
                work: [],
                education: [],
                skills: [],
                projects: [],
            }} />);

            expect(screen.getByTestId('template-renderer')).toHaveAttribute('data-direction', 'rtl');
        });
    });

    describe('PDF Download', () => {
        it('disables download button when no resume data', () => {
            renderWithProviders(<TemplateGallery />);

            const downloadButton = screen.getAllByRole('button', { name: /download pdf/i })[0];
            expect(downloadButton).toBeDisabled();
        });

        it('sends RTL direction to server PDF generation for mixed Arabic/English content', async () => {
            mockContentLanguage = 'mixed';

            renderWithProviders(<TemplateGallery resumeData={{
                basics: { name: 'سارة الأحمد', label: 'Product Manager' },
                work: [],
                education: [],
                skills: [],
                projects: [],
            }} />);

            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);

            await waitFor(() => {
                expect(globalThis.fetch).toHaveBeenCalledWith(
                    '/.netlify/functions/generate-pdf',
                    expect.objectContaining({
                        method: 'POST',
                        body: expect.stringContaining('"direction":"rtl"'),
                    })
                );
            });
        });

        it('sends a light-themed clone to server PDF generation even when the app root is dark', async () => {
            document.documentElement.classList.add('dark');
            document.documentElement.setAttribute('data-theme', 'dark');

            renderWithProviders(<TemplateGallery resumeData={{
                basics: { name: 'Test User', label: 'Engineer' },
                work: [],
                education: [],
                skills: [],
                projects: [],
            }} />);

            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);

            await waitFor(() => {
                expect(globalThis.fetch).toHaveBeenCalledWith(
                    '/.netlify/functions/generate-pdf',
                    expect.objectContaining({ method: 'POST' })
                );
            });

            const pdfCall = globalThis.fetch.mock.calls.find(([url]) => url === '/.netlify/functions/generate-pdf');
            const body = JSON.parse(pdfCall[1].body);
            expect(body.html).toContain('data-pdf-theme="light"');
            expect(body.html).toContain('data-theme="light"');
            expect(body.html).not.toMatch(/\bclass="[^"]*\bdark\b/);
        });

        it('server PDF renderer forces a light color scheme and white page background', async () => {
            const { readFileSync } = await import('fs');
            const { join } = await import('path');
            const source = readFileSync(
                join(__dirname, '../../netlify/functions/generate-pdf.ts'),
                'utf-8'
            );

            expect(source).toMatch(/color-scheme:\s*light/);
            expect(source).toMatch(/background:\s*#fff(?:fff)?\s*!important/);
        });

        it('keeps template roots and client PDF fallback explicitly light', async () => {
            const { readFileSync } = await import('fs');
            const { join } = await import('path');
            const templateSources = [
                'ModernProfessional.tsx',
                'ExecutiveProfessional.tsx',
                'TechnicalEngineer.tsx',
                'ATSOptimized.tsx',
            ].map((fileName) => readFileSync(
                join(__dirname, `../components/templates/${fileName}`),
                'utf-8'
            ));
            const exportSource = readFileSync(
                join(__dirname, '../components/sections/TemplatesSection.tsx'),
                'utf-8'
            );
            const cssSource = readFileSync(join(__dirname, '../index.css'), 'utf-8');

            templateSources.forEach((source) => {
                expect(source).toContain("backgroundColor: '#ffffff'");
                expect(source).toContain("color: '#111827'");
                expect(source).toContain("colorScheme: 'light'");
            });
            expect(exportSource).toContain('const fallbackClone = previewSnapshot.cloneNode(true)');
            expect(exportSource).toContain('forceLightThemeForPdf(fallbackClone)');
            expect(exportSource).toContain("backgroundColor: '#ffffff'");
            expect(cssSource).toMatch(/\[data-resume-preview\]\s*\{[\s\S]*color-scheme:\s*light/);
        });

        it('passes RTL direction to DOCX export for mixed Arabic/English content', async () => {
            mockContentLanguage = 'mixed';

            renderWithProviders(<TemplateGallery resumeData={{
                basics: { name: 'سارة الأحمد', label: 'Product Manager' },
                work: [],
                education: [],
                skills: [],
                projects: [],
            }} />);

            fireEvent.click(screen.getByRole('button', { name: /download docx/i }));

            await waitFor(() => {
                expect(exportResumeAsDocx).toHaveBeenCalledWith(
                    expect.objectContaining({
                        basics: expect.objectContaining({ name: 'سارة الأحمد' }),
                    }),
                    expect.objectContaining({ direction: 'rtl' })
                );
            });
        });

        it('shows explicit choices without rasterizing on server failure', async () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            globalThis.fetch.mockResolvedValueOnce({
                ok: false,
                status: 500,
                blob: () => Promise.resolve(new Blob([], { type: 'application/pdf' })),
            });

            try {
                renderWithProviders(<TemplateGallery resumeData={{
                    basics: { name: 'Sara Ahmed', label: 'Product Manager', summary: 'a' },
                    work: [],
                    education: [],
                    skills: [],
                    projects: [],
                }} />);

                fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);

                await waitFor(() => {
                    expect(screen.getByRole('alert')).toHaveTextContent(
                        'Export failed. Please try again, or switch to the ATS-friendly template and retry.'
                    );
                });
                expect(screen.getByRole('button', { name: 'Retry PDF' })).toBeInTheDocument();
                expect(screen.getByRole('group', { name: 'PDF export options' })).toHaveTextContent('Download DOCX');
                expect(toCanvas).not.toHaveBeenCalled();
                expect(Sentry.captureException).toHaveBeenCalledWith(expect.objectContaining({ message: 'pdf/export-failed' }), {
                    fingerprint: ['pdf_export_failed'], tags: { 'watheq.outcome': 'pdf_export_failed', area: 'pdf-export', templateId: 'modern-professional', stage: 'request', code: 'export_failed', status: '500' },
                    extra: { httpStatus: 500, operationId: expect.stringMatching(/^[a-f0-9-]{36}$/i) },
                });
                expect(globalThis.fetch.mock.calls[0][1].headers['x-watheq-operation-id']).toBe(Sentry.captureException.mock.calls[0][1].extra.operationId);
                expect(JSON.stringify(Sentry.captureException.mock.calls)).not.toContain('Sara Ahmed');
                expect(screen.queryByText(/canvas failed/i)).not.toBeInTheDocument();
            } finally {
                consoleError.mockRestore();
            }
        });

        it('rejects a blank client-fallback canvas instead of downloading an empty PDF', async () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            globalThis.fetch.mockResolvedValueOnce({
                ok: false,
                status: 500,
                blob: () => Promise.resolve(new Blob([], { type: 'application/pdf' })),
            });
            // A canvas whose every sampled pixel is opaque white — same signature as
            // the blank-page bug where html-to-image rasterized an empty capture.
            const blankPixelRow = new Uint8ClampedArray(400 * 4).fill(255);
            const blankCanvas = {
                width: 400,
                height: 400,
                getContext: () => ({
                    getImageData: () => ({ data: blankPixelRow }),
                }),
                toDataURL: () => 'data:image/png;base64,blank',
            };
            toCanvas.mockResolvedValueOnce(blankCanvas);

            try {
                renderWithProviders(<TemplateGallery resumeData={{
                    basics: { name: 'Sara Ahmed', label: 'Product Manager', summary: 'a' },
                    work: [],
                    education: [],
                    skills: [],
                    projects: [],
                }} />);

                fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);

                fireEvent.click(await screen.findByRole('button', { name: 'Download image-only PDF' }));

                await waitFor(() => {
                    expect(screen.getByRole('alert')).toHaveTextContent(
                        'Export failed. Please try again, or switch to the ATS-friendly template and retry.'
                    );
                });
                expect(analytics.trackExportFailed).toHaveBeenCalledWith(
                    expect.any(String),
                    'pdf_image',
                    'fallback_blank'
                );
            } finally {
                consoleError.mockRestore();
            }
        });

        it('captures the client fallback from an in-viewport sandbox and removes it after saving', async () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            globalThis.fetch.mockResolvedValueOnce({
                ok: false,
                status: 500,
                blob: () => Promise.resolve(new Blob([], { type: 'application/pdf' })),
            });
            const nonBlankPixelRow = new Uint8ClampedArray(400 * 4).fill(255);
            nonBlankPixelRow[0] = 32;
            const canvas = {
                width: 400,
                height: 400,
                getContext: () => ({
                    getImageData: () => ({ data: nonBlankPixelRow }),
                }),
                toDataURL: () => 'data:image/png;base64,nonblank',
            };
            const pdf = {
                internal: { pageSize: { getWidth: () => 210, getHeight: () => 297 } },
                addImage: vi.fn(),
                addPage: vi.fn(),
                setFillColor: vi.fn(),
                rect: vi.fn(),
                output: vi.fn(() => new Blob(['image-only PDF'])),
            };
            let capturedClone;
            let captureHost;
            toCanvas.mockImplementationOnce((element) => {
                capturedClone = element;
                captureHost = element.parentElement;
                return Promise.resolve(canvas);
            });
            jsPDF.mockImplementationOnce(function MockPdf() {
                return pdf;
            });

            try {
                renderWithProviders(<TemplateGallery resumeData={{
                    basics: { name: 'Sara Ahmed', label: 'Product Manager', summary: 'a' },
                    work: [],
                    education: [],
                    skills: [],
                    projects: [],
                }} />);

                fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);

                fireEvent.click(await screen.findByRole('button', { name: 'Download image-only PDF' }));

                await waitFor(() => expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), expect.stringMatching(/\.pdf$/)));
                expect(Sentry.captureException).not.toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ tags: expect.objectContaining({ 'watheq.outcome': 'pdf_raster_only' }) }));
                await waitFor(() => expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Image-only PDF prepared — text cannot be selected.'));
                expect(captureHost).toHaveAttribute('data-pdf-capture-host', 'true');
                expect(capturedClone.style.left).not.toBe('-9999px');
                expect(captureHost).not.toBeInTheDocument();
                expect(analytics.trackExportSuccess).toHaveBeenCalledWith(expect.any(String), 'pdf_image');
            } finally {
                consoleError.mockRestore();
            }
        });

        it('shows a localized error when DOCX export fails', async () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            exportResumeAsDocx.mockRejectedValueOnce(new Error('docx failed'));

            try {
                renderWithProviders(<TemplateGallery resumeData={{
                    basics: { name: 'Sara Ahmed', label: 'Product Manager', summary: 'a' },
                    work: [],
                    education: [],
                    skills: [],
                    projects: [],
                }} />);

                fireEvent.click(screen.getByRole('button', { name: /download docx/i }));

                await waitFor(() => {
                    expect(screen.getByRole('alert')).toHaveTextContent(
                        'Export failed. Please try again, or switch to the ATS-friendly template and retry.'
                    );
                });
                expect(screen.queryByText(/docx failed/i)).not.toBeInTheDocument();
            } finally {
                consoleError.mockRestore();
            }
        });
    });

    describe('Guest-preview export gate', () => {
        const resumeData = {
            basics: { name: 'Sara Ahmed', label: 'Product Manager', summary: 'a' },
            work: [],
            education: [],
            skills: [],
            projects: [],
        };

        it('exports directly when there are no applied optimizations', async () => {
            useResumeStore.__setMockState({ optimizations: [], optimizationOrigin: 'guest_preview' });
            renderWithProviders(<TemplateGallery resumeData={resumeData} />);

            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);

            await waitFor(() => {
                expect(globalThis.fetch).toHaveBeenCalled();
            });
            expect(screen.queryByTestId('confirm-reoptimize-modal')).not.toBeInTheDocument();
        });

        it('exports directly when applied optimizations came from a paid run', async () => {
            useResumeStore.__setMockState({
                originalResume: resumeData,
                showOptimized: true,
                optimizations: [{ sectionId: 's1', sectionType: 'summary', original: 'a', optimized: 'b', applied: true, evidence: { status: 'source_matched' } }],
                optimizationOrigin: 'paid',
                // hasAppliedOptimizations=true routes TemplatesSection to store data —
                // give it something so hasRealResume/export can proceed.
                getActiveResume: () => ({ ...resumeData, basics: { ...resumeData.basics, summary: 'b' } }),
            });
            renderWithProviders(<TemplateGallery resumeData={resumeData} />);

            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);

            await waitFor(() => {
                expect(globalThis.fetch).toHaveBeenCalled();
            });
            expect(screen.queryByTestId('confirm-reoptimize-modal')).not.toBeInTheDocument();
        });

        it('blocks PDF export behind a re-optimize confirmation when optimizations came from a guest preview', async () => {
            useResumeStore.__setMockState({
                optimizations: [{ sectionId: 's1', sectionType: 'summary', original: 'a', optimized: 'b', applied: true }],
                optimizationOrigin: 'guest_preview',
                getActiveResume: () => ({ ...resumeData, basics: { ...resumeData.basics, summary: 'b' } }),
            });
            renderWithProviders(<TemplateGallery resumeData={resumeData} onRequirePaidReoptimize={vi.fn()} />);

            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);

            expect(await screen.findByTestId('confirm-reoptimize-modal')).toBeInTheDocument();
            expect(globalThis.fetch).not.toHaveBeenCalled();
        });

        it('runs the paid re-optimize on confirm, then proceeds with the export', async () => {
            useResumeStore.__setMockState({
                originalResume: resumeData,
                showOptimized: true,
                optimizations: [{ sectionId: 's1', sectionType: 'summary', original: 'a', optimized: 'b', applied: true, evidence: { status: 'source_matched' } }],
                optimizationOrigin: 'guest_preview',
                getActiveResume: () => ({ ...resumeData, basics: { ...resumeData.basics, summary: 'b' } }),
            });
            const paidResume = { ...resumeData, basics: { ...resumeData.basics, summary: 'Paid run summary' } };
            const onRequirePaidReoptimize = vi.fn().mockImplementation(() => {
                useResumeStore.__setMockState({ originalResume: paidResume, optimizations: [], getActiveResume: () => paidResume });
                return Promise.resolve({ score: 80 });
            });
            renderWithProviders(<TemplateGallery resumeData={resumeData} onRequirePaidReoptimize={onRequirePaidReoptimize} />);

            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            fireEvent.click(await screen.findByText('Confirm'));

            await waitFor(() => {
                expect(onRequirePaidReoptimize).toHaveBeenCalledTimes(1);
                expect(globalThis.fetch).toHaveBeenCalled();
            });
            const body = JSON.parse(globalThis.fetch.mock.calls.find(([url]) => url === '/.netlify/functions/generate-pdf')[1].body);
            expect(body.html).toContain('Paid run summary');
        });

        it('does not export when the paid re-optimize fails or is aborted', async () => {
            useResumeStore.__setMockState({
                optimizations: [{ sectionId: 's1', sectionType: 'summary', original: 'a', optimized: 'b', applied: true }],
                optimizationOrigin: 'guest_preview',
                getActiveResume: () => resumeData,
            });
            const onRequirePaidReoptimize = vi.fn().mockResolvedValue(null);
            renderWithProviders(<TemplateGallery resumeData={resumeData} onRequirePaidReoptimize={onRequirePaidReoptimize} />);

            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            fireEvent.click(await screen.findByText('Confirm'));

            await waitFor(() => {
                expect(onRequirePaidReoptimize).toHaveBeenCalledTimes(1);
            });
            expect(globalThis.fetch).not.toHaveBeenCalled();
        });
    });

    describe('composed document review', () => {
        const resume = { basics: { name: 'Sara Ahmed', summary: 'Original summary' }, work: [], education: [], skills: [], projects: [] };
        const unresolved = { sectionId: 'summary-1', sectionType: 'summary', original: 'Original summary',
            optimized: 'Unsupported claim', applied: true, evidence: { status: 'needs_review' } };

        it('exports the same reviewed composition to PDF and DOCX despite legacy suggestion metadata', async () => {
            const withLegacySuggestion = { ...resume,
                meta: { aiAnalysisResult: { summary_rewrite: 'Unreviewed legacy suggestion' } } };
            useResumeStore.__setMockState({ originalResume: withLegacySuggestion, getActiveResume: () => withLegacySuggestion });
            renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
            fireEvent.click(screen.getByRole('button', { name: /download docx/i }));
            await waitFor(() => expect(exportResumeAsDocx).toHaveBeenCalled());
            const body = JSON.parse(globalThis.fetch.mock.calls.find(([url]) => url === '/.netlify/functions/generate-pdf')[1].body);
            expect(body.html).toContain('Original summary');
            expect(body.html).not.toContain('Unreviewed legacy suggestion');
            expect(exportResumeAsDocx.mock.calls[0][0].basics.summary).toBe('Original summary');
        });

        it.each([429, 503])('keeps busy response %s retryable without rasterizing', async (status) => {
            globalThis.fetch.mockResolvedValueOnce({ ok: false, status });
            renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'Sara Ahmed' }, work: [] }} />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            expect(await screen.findByRole('button', { name: 'Retry PDF' })).toBeInTheDocument();
            expect(screen.getByRole('alert')).toHaveTextContent('The PDF renderer was busy');
            expect(toCanvas).not.toHaveBeenCalled();
        });

        it('keeps a timed-out server attempt retryable', async () => {
            globalThis.fetch.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
            renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'Sara Ahmed' }, work: [] }} />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            expect(await screen.findByRole('button', { name: 'Retry PDF' })).toBeInTheDocument();
            expect(toCanvas).not.toHaveBeenCalled();
        });

        it('does not download a blank server file', async () => {
            globalThis.fetch.mockResolvedValueOnce({ ok: true, blob: () => Promise.resolve(new Blob()) });
            renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'Sara Ahmed' }, work: [] }} />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            expect(await screen.findByRole('button', { name: 'Retry PDF' })).toBeInTheDocument();
            expect(saveAs).not.toHaveBeenCalled();
            expect(toCanvas).not.toHaveBeenCalled();
        });

        it('retains an unverified server PDF for an explicit decision', async () => {
            checkPdfBlob.mockResolvedValueOnce({ state: 'unverified', missingFieldIds: ['name'] });
            renderWithProviders(<TemplateGallery resumeData={{ basics: { name: 'Sara Ahmed' }, work: [] }} />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            expect(await screen.findByRole('button', { name: 'Download unverified PDF' })).toBeInTheDocument();
            expect(saveAs).not.toHaveBeenCalled();
            expect(toCanvas).not.toHaveBeenCalled();
            fireEvent.click(screen.getByRole('button', { name: 'Download unverified PDF' }));
            expect(saveAs).toHaveBeenCalled();
            expect(analytics.trackExportSuccess).toHaveBeenCalledWith(expect.any(String), 'pdf_unverified');
        });

        it('invalidates recovery after the current resume changes', async () => {
            const original = { basics: { name: 'Sara Ahmed', summary: 'Reviewed summary' }, work: [] };
            useResumeStore.__setMockState({ originalResume: original });
            globalThis.fetch.mockResolvedValueOnce({ ok: false, status: 500 });
            const view = renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            await screen.findByRole('button', { name: 'Retry PDF' });
            const later = { basics: { name: 'Sara Ahmed', summary: 'Later summary' }, work: [] };
            useResumeStore.__setMockState({ originalResume: later });
            view.rerender(<DirectionProvider><TemplateGallery /></DirectionProvider>);
            expect(screen.queryByRole('button', { name: 'Retry PDF' })).not.toBeInTheDocument();
            expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        });

        it.each(['pdf', 'docx'])('blocks an included unresolved edit before %s generation and opens that section', async (format) => {
            useResumeStore.__setMockState({ originalResume: resume, showOptimized: true, optimizations: [unresolved],
                getActiveResume: () => ({ ...resume, basics: { ...resume.basics, summary: unresolved.optimized } }) });
            const onReviewSections = vi.fn();
            renderWithProviders(<TemplateGallery onReviewSections={onReviewSections} />);
            fireEvent.click(screen.getByRole('button', { name: format === 'pdf' ? /download pdf/i : /download docx/i }));
            await waitFor(() => expect(onReviewSections).toHaveBeenCalledWith(['summary-1']));
            expect(globalThis.fetch).not.toHaveBeenCalled();
            expect(exportResumeAsDocx).not.toHaveBeenCalled();
        });

        it('keeps export blocked when review navigation is unavailable', async () => {
            useResumeStore.__setMockState({ originalResume: resume, showOptimized: true, optimizations: [unresolved],
                getActiveResume: () => ({ ...resume, basics: { ...resume.basics, summary: unresolved.optimized } }) });
            renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getByRole('button', { name: /download docx/i }));
            await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Review the highlighted changes before downloading.'));
            expect(exportResumeAsDocx).not.toHaveBeenCalled();
        });

        it.each(['pdf', 'docx'])('allows original, unapplied, and failed-merge cards for %s', async (format) => {
            useResumeStore.__setMockState({ originalResume: resume, showOptimized: true,
                optimizations: [{ ...unresolved, applied: false }, { ...unresolved, sectionId: 'missing-work', sectionType: 'experience', original: 'Absent bullet' }] });
            renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getByRole('button', { name: format === 'pdf' ? /download pdf/i : /download docx/i }));
            await waitFor(() => expect(format === 'pdf' ? globalThis.fetch : exportResumeAsDocx).toHaveBeenCalled());
        });

        it.each(['pdf', 'docx'])('requires fingerprint-bound legacy document confirmation for %s', async (format) => {
            useResumeStore.__setMockState({ optimizations: [unresolved] });
            renderWithProviders(<TemplateGallery resumeData={resume} />);
            fireEvent.click(screen.getByRole('button', { name: format === 'pdf' ? /download pdf/i : /download docx/i }));
            expect(await screen.findByRole('dialog', { name: /review current document/i })).toBeInTheDocument();
            expect(globalThis.fetch).not.toHaveBeenCalled();
            expect(exportResumeAsDocx).not.toHaveBeenCalled();
            fireEvent.click(screen.getByRole('button', { name: /i reviewed this document/i }));
            await waitFor(() => expect(format === 'pdf' ? globalThis.fetch : exportResumeAsDocx).toHaveBeenCalled());
        });

        it('invalidates legacy review when the displayed document changes', async () => {
            let visibleResume = resume;
            useResumeStore.__setMockState({ optimizations: [unresolved], getActiveResume: () => visibleResume });
            const view = renderWithProviders(<TemplateGallery resumeData={resume} />);
            fireEvent.click(screen.getByRole('button', { name: /download docx/i }));
            fireEvent.click(await screen.findByRole('button', { name: /i reviewed this document/i }));
            await waitFor(() => expect(exportResumeAsDocx).toHaveBeenCalledTimes(1));
            visibleResume = { ...resume, basics: { ...resume.basics, summary: 'Later summary' } };
            useResumeStore.__setMockState({ getActiveResume: () => visibleResume });
            view.rerender(<DirectionProvider><TemplateGallery resumeData={resume} /></DirectionProvider>);
            fireEvent.click(screen.getByRole('button', { name: /download docx/i }));
            expect(await screen.findByRole('dialog', { name: /review current document/i })).toBeInTheDocument();
            expect(exportResumeAsDocx).toHaveBeenCalledTimes(1);
        });

        it('blocks a stale preview that differs from the composed document', async () => {
            useResumeStore.__setMockState({ originalResume: resume, showOptimized: true, optimizations: [
                { ...unresolved, evidence: { status: 'source_matched' } }], getActiveResume: () => resume });
            renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
            expect(globalThis.fetch).not.toHaveBeenCalled();
        });

        it('ignores the captured PDF when the resume changes during generation', async () => {
            useResumeStore.__setMockState({ originalResume: resume });
            let release;
            globalThis.fetch.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
            renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
            useResumeStore.__setMockState({ originalResume: { ...resume, basics: { ...resume.basics, summary: 'Later summary' } } });
            await act(async () => release({ ok: true, blob: () => Promise.resolve(new Blob(['pdf'], { type: 'application/pdf' })) }));
            expect(saveAs).not.toHaveBeenCalled();
            expect(checkPdfBlob).not.toHaveBeenCalled();
            const body = JSON.parse(globalThis.fetch.mock.calls.find(([url]) => url === '/.netlify/functions/generate-pdf')[1].body);
            expect(body.html).toContain('Original summary');
            expect(body.html).not.toContain('Later summary');
        });

        it.each(['success', 'failure'])('ignores a late PDF %s after a new DOCX request', async (outcome) => {
            useResumeStore.__setMockState({ originalResume: resume });
            let releasePdf;
            globalThis.fetch.mockImplementationOnce(() => new Promise((resolve) => { releasePdf = resolve; }));
            renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));

            fireEvent.click(screen.getByRole('button', { name: /download docx/i }));
            await waitFor(() => expect(exportResumeAsDocx).toHaveBeenCalledTimes(1));
            await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));

            await act(async () => {
                releasePdf(outcome === 'success'
                    ? { ok: true, blob: () => Promise.resolve(new Blob(['pdf'], { type: 'application/pdf' })) }
                    : { ok: false, status: 500 });
            });
            expect(saveAs).toHaveBeenCalledTimes(1);
            expect(checkPdfBlob).not.toHaveBeenCalled();
            expect(screen.queryByRole('group', { name: 'PDF export options' })).not.toBeInTheDocument();
            expect(screen.queryByText('Selectable text checked')).not.toBeInTheDocument();
        });

        it('ignores a text check that finishes after a new DOCX request', async () => {
            useResumeStore.__setMockState({ originalResume: resume });
            let releaseCheck;
            checkPdfBlob.mockImplementationOnce(() => new Promise((resolve) => { releaseCheck = resolve; }));
            renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            await waitFor(() => expect(checkPdfBlob).toHaveBeenCalledTimes(1));
            fireEvent.click(screen.getByRole('button', { name: /download docx/i }));
            await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));
            await act(async () => releaseCheck({ state: 'text_checked', missingFieldIds: [] }));
            expect(saveAs).toHaveBeenCalledTimes(1);
            expect(screen.queryByText('Selectable text checked')).not.toBeInTheDocument();
        });

        it('does not download when the PDF request finishes after unmount', async () => {
            useResumeStore.__setMockState({ originalResume: resume });
            let releasePdf;
            globalThis.fetch.mockImplementationOnce(() => new Promise((resolve) => { releasePdf = resolve; }));
            const view = renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getAllByRole('button', { name: /download pdf/i })[0]);
            await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
            view.unmount();
            await act(async () => releasePdf({ ok: true, blob: () => Promise.resolve(new Blob(['pdf'], { type: 'application/pdf' })) }));
            expect(saveAs).not.toHaveBeenCalled();
            expect(checkPdfBlob).not.toHaveBeenCalled();
        });

        it.each(['resume', 'formatting', 'applied edits', 'template'])('cancels direct DOCX and clears busy state when %s changes during generation', async input => {
            useResumeStore.__setMockState({ originalResume: resume });
            let release;
            exportResumeAsDocx.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
            const view = renderWithProviders(<TemplateGallery />);
            fireEvent.click(screen.getByRole('button', { name: /download docx/i }));
            await waitFor(() => expect(exportResumeAsDocx).toHaveBeenCalled());
            expect(screen.getByRole('button', { name: 'Generating...' })).toBeDisabled();
            if (input === 'resume') useResumeStore.__setMockState({ originalResume: { ...resume, basics: { ...resume.basics, summary: 'Later summary' } } });
            if (input === 'formatting') useResumeStore.__setMockState({ displayOptions: { ...useResumeStore.getState().displayOptions, fontSize: 2 } });
            if (input === 'applied edits') useResumeStore.__setMockState({ optimizations: [{ ...unresolved, applied: true }] });
            if (input === 'template') fireEvent.click(screen.getByRole('button', { name: 'Khobar — Technical' }));
            view.rerender(<DirectionProvider><TemplateGallery /></DirectionProvider>);
            expect(screen.queryByRole('button', { name: 'Generating...' })).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: /download docx/i })).not.toBeDisabled();
            await act(async () => release(new Blob(['stale docx'])));
            expect(saveAs).not.toHaveBeenCalled();
            expect(useResumeStore.getState().setHasDownloaded).not.toHaveBeenCalled();
            expect(exportResumeAsDocx.mock.calls[0][0].basics.summary).toBe('Original summary');
            useResumeStore.__setMockState({ displayOptions: { fontSize: 1, showPageBreaks: false, boldKeywords: false } });
        });

        it('cancels direct DOCX before generation when the resume changes during snapshot hashing', async () => {
            useResumeStore.__setMockState({ originalResume: resume });
            let releaseHash;
            const digest = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(() => new Promise(resolve => { releaseHash = resolve; }));
            try {
                const view = renderWithProviders(<TemplateGallery />);
                fireEvent.click(screen.getByRole('button', { name: /download docx/i }));
                await waitFor(() => expect(digest).toHaveBeenCalled());
                useResumeStore.__setMockState({ originalResume: { ...resume, basics: { ...resume.basics, summary: 'Later summary' } } });
                view.rerender(<DirectionProvider><TemplateGallery /></DirectionProvider>);
                await act(async () => releaseHash(new ArrayBuffer(32)));
                expect(exportResumeAsDocx).not.toHaveBeenCalled();
                expect(saveAs).not.toHaveBeenCalled();
                expect(useResumeStore.getState().setHasDownloaded).not.toHaveBeenCalled();
                expect(screen.getByRole('button', { name: /download docx/i })).not.toBeDisabled();
            } finally {
                digest.mockRestore();
            }
        });
    });

    describe('Floating Selector', () => {
        it('renders template selector in floating bar', () => {
            renderWithProviders(<TemplateGallery />);

            // Template selector renders pills - Riyadh should be visible
            expect(screen.getAllByText('Riyadh — Professional').length).toBeGreaterThan(0);
        });

        it('template pills are clickable', () => {
            renderWithProviders(<TemplateGallery />);

            // Find all template buttons (portaled to document.body)
            const allButtons = document.body.querySelectorAll('button');
            const templateButtons = Array.from(allButtons).filter(btn => {
                const text = btn.textContent?.trim();
                return ['Riyadh — Professional', 'Khobar — Technical', 'Qiddiya — Classic'].includes(text || '');
            });

            expect(templateButtons.length).toBeGreaterThanOrEqual(3);

            // Click on Khobar
            const techButton = templateButtons.find(btn => btn.textContent?.includes('Khobar — Technical'));
            if (techButton) {
                fireEvent.click(techButton);
                // Verify click doesn't cause errors
                expect(screen.getAllByText('Khobar — Technical').length).toBeGreaterThan(0);
            }
        });
    });

    describe('Mobile Responsive Contracts', () => {
        it.each([360, 390, 768])('keeps export controls compact and available at %ipx', (width) => {
            setViewportWidth(width);
            const { container } = renderWithProviders(<TemplateGallery />);

            const mobileActionRow = container.querySelector('.md\\:hidden.flex-wrap');
            const mobileButtons = Array.from(mobileActionRow?.querySelectorAll('button') ?? []);
            const pdfButton = mobileButtons.find((button) => button.textContent?.trim() === 'PDF file');
            const docxButton = mobileButtons.find((button) => button.textContent?.trim() === 'DOCX file');
            const editButton = mobileButtons.find((button) => button.textContent?.trim() === 'Edit');

            expect(mobileActionRow).toHaveClass('md:hidden', 'flex-wrap');
            expect(pdfButton).toHaveClass('!text-xs');
            expect(docxButton).toHaveClass('!text-xs');
            expect(editButton).toHaveClass('!text-xs');
        });

        it.each([360, 390, 768])('keeps the A4 preview scaled inside a horizontally clipped preview area at %ipx', (width) => {
            setViewportWidth(width);
            renderWithProviders(<TemplateGallery />);

            const preview = screen.getByTestId('template-renderer');
            const scaleWrapper = preview.closest('div[style*="scale"]');
            const scrollArea = scaleWrapper?.parentElement?.parentElement;
            const scale = getPreviewScale(scaleWrapper);

            expect(scaleWrapper?.getAttribute('style')).toContain('width: 210mm');
            expect(scale).toBeGreaterThanOrEqual(0.35);
            expect(scale).toBeLessThanOrEqual(0.9);
            expect(scrollArea).toHaveClass('overflow-x-hidden', 'overflow-y-auto');
        });

        it('keeps the tablet preview below desktop scale when the viewport is 768px wide', () => {
            setViewportWidth(768);
            renderWithProviders(<TemplateGallery />);

            const preview = screen.getByTestId('template-renderer');
            const scaleWrapper = preview.closest('div[style*="scale"]');

            expect(getPreviewScale(scaleWrapper)).toBeLessThan(0.9);
        });

        it('keeps advanced formatting and zoom controls hidden until requested', () => {
            setViewportWidth(768);
            const { container } = renderWithProviders(<TemplateGallery />);

            expect(container.querySelector('.hidden.lg\\:block.flex-shrink-0')).not.toBeInTheDocument();
            expect(container.querySelector('.hidden.lg\\:flex')).not.toBeInTheDocument();
            fireEvent.click(screen.getAllByRole('button', { name: /advanced formatting/i })[0]);

            expect(container.querySelector('.hidden.lg\\:block.flex-shrink-0')).toBeInTheDocument();
            expect(container.querySelector('.hidden.lg\\:flex')).toBeInTheDocument();
        });

        it.each([360, 390, 768])('keeps the floating template selector within the viewport at %ipx', (width) => {
            setViewportWidth(width);
            renderWithProviders(<TemplateGallery />);

            const templateButton = screen.getAllByText('Riyadh — Professional')
                .map((node) => node.closest('button'))
                .find(Boolean);
            const selector = templateButton?.closest('div.fixed');

            expect(selector).toHaveClass('fixed', 'z-50');
            expect(selector?.getAttribute('style')).toContain('max-width: calc(100vw - 16px)');
            expect(templateButton).toHaveClass('whitespace-nowrap', 'shrink-0');
        });
    });

    describe('Accessibility', () => {
        it('restores the saved template ID when reopening the gallery', () => {
            useResumeStore.__setMockState({ selectedTemplate: 'executive-professional' });
            renderWithProviders(<TemplateGallery />);
            expect(screen.getByRole('button', { name: 'Neom — Executive' })).toHaveAttribute('aria-pressed', 'true');
        });
        it('exposes the selected template to assistive technology', () => {
            renderWithProviders(<TemplateGallery />);
            expect(screen.getByRole('button', { name: 'Riyadh — Professional' })).toHaveAttribute('aria-pressed', 'true');
            const next = screen.getByRole('button', { name: 'Khobar — Technical' });
            expect(next).toHaveAttribute('aria-pressed', 'false');
            fireEvent.click(next);
            expect(next).toHaveAttribute('aria-pressed', 'true');
            expect(screen.getByRole('button', { name: 'Riyadh — Professional' })).toHaveAttribute('aria-pressed', 'false');
        });

        it('all buttons are keyboard accessible', () => {
            renderWithProviders(<TemplateGallery />);

            const buttons = screen.getAllByRole('button');
            expect(buttons.length).toBeGreaterThan(0);
            buttons.forEach(button => {
                // Verify keyboard accessibility: buttons should have a tabIndex >= 0
                expect(button.tabIndex).toBeGreaterThanOrEqual(0);
            });
        });

        it('has proper heading hierarchy', () => {
            renderWithProviders(<TemplateGallery />);

            // Should have h3 for template name
            const h3 = screen.getByRole('heading', { level: 3 });
            expect(h3).toBeInTheDocument();
        });

        it('section has proper ARIA structure', () => {
            const { container } = renderWithProviders(<TemplateGallery />);

            // Should have main content areas
            expect(container.querySelector('.flex-1')).toBeInTheDocument();
        });
    });
});

describe('Template Data Structure', () => {
    it('resumeTemplates has required properties', async () => {
        const { resumeTemplates } = await import('../lib/data/resumeTemplates');

        resumeTemplates.forEach(template => {
            expect(template).toHaveProperty('id');
            expect(template).toHaveProperty('name');
            expect(template).toHaveProperty('category');
            expect(template).toHaveProperty('structure');
            expect(template).toHaveProperty('formatting');
        });
    });

    it('all templates have unique IDs', async () => {
        const { resumeTemplates } = await import('../lib/data/resumeTemplates');

        const ids = resumeTemplates.map(t => t.id);
        const uniqueIds = new Set(ids);

        expect(uniqueIds.size).toBe(ids.length);
    });

    it('getTemplateById returns correct template', async () => {
        const { getTemplateById } = await import('../lib/data/resumeTemplates');

        const template = getTemplateById('modern-professional');
        expect(template).toBeDefined();
        expect(template?.name).toBe('Riyadh — Professional');
    });

    it('getTemplateById returns null for unknown ID', async () => {
        const { getTemplateById } = await import('../lib/data/resumeTemplates');

        const template = getTemplateById('unknown-template');
        expect(template).toBeNull();
    });

    it('TEMPLATE_CATEGORIES has expected values', async () => {
        const { TEMPLATE_CATEGORIES } = await import('../lib/data/resumeTemplates');

        expect(TEMPLATE_CATEGORIES.MODERN).toBe('modern');
        expect(TEMPLATE_CATEGORIES.CLASSIC).toBe('classic');
        expect(TEMPLATE_CATEGORIES.TECHNICAL).toBe('technical');
    });
});
