import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useResumeLibraryStore, type ResumeLibraryEntry } from '@/lib/resumeLibrary';
import type { ResumeSchema } from '@/types/resume';
import UploadSection from './UploadSection';
import { useConsentStore } from '@/lib/stores/consentStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'ar' },
    t: (key: string, fallback: string, values?: Record<string, string>) =>
      (fallback ?? key).replace(/\{\{(\w+)\}\}/g, (_match, key: string) => values?.[key] ?? key),
  }),
}));
vi.mock('../ui/UploadCard', () => ({
  default: ({ onFileSelect, onCancel }: { onFileSelect: (file: File) => void; onCancel: () => void }) => (
    <div data-testid="upload-card">
      <button type="button" onClick={() => onFileSelect(new File(['synthetic'], 'resume.txt', { type: 'text/plain' }))}>Start import</button>
      <button type="button" onClick={onCancel}>Cancel import</button>
    </div>
  ),
}));

it('offers immediate selection from saved resumes before one is active', () => {
  const parsedResume = { basics: { name: 'Candidate' } } as ResumeSchema;
  const entries = [
    { id: 'one', name: 'Resume A.pdf', parsedResume, plainText: 'Resume A text', fingerprint: 'a', createdAt: 1, updatedAt: 1 },
    { id: 'two', name: 'Resume B.pdf', parsedResume, plainText: 'Resume B text', fingerprint: 'b', createdAt: 2, updatedAt: 2 },
  ] as ResumeLibraryEntry[];
  useResumeLibraryStore.setState({ entries, activeResumeId: null, initialized: true });
  const activate = vi.fn();

  const { container } = render(
    <UploadSection
      onParseResume={vi.fn().mockResolvedValue({})}
      resumeDocument={{ fileName: 'Resume A.pdf', plainText: 'Resume A text' }}
      onToast={vi.fn()}
      onClear={vi.fn()}
      onActivateResume={activate}
    />,
  );

  const manager = container.querySelector('details');
  expect(manager).not.toBeNull();
  expect(manager).toHaveAttribute('open');
  fireEvent.click(screen.getByRole('button', { name: 'Use Resume B.pdf' }));
  expect(activate).toHaveBeenCalledWith('two');
  expect(screen.getByRole('button', { name: 'Rename Resume B.pdf' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove Resume B.pdf' })).toBeInTheDocument();
});

it.each(['user cancellation', 'tab cleanup'])('only counts an explicit import cancellation (%s)', async action => {
  const fetcher = vi.fn(async (_url: string, _options: { body: string }) => new Response());
  vi.stubGlobal('fetch', fetcher);
  vi.stubEnv('VITE_DEPLOY_CONTEXT', 'deploy-preview');
  vi.stubEnv('VITE_POSTHOG_PREVIEW_ENABLED', 'true');
  useConsentStore.getState().setConsent('analyticsConsent', true);
  try {
    const parse = vi.fn((_input: unknown, signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const view = render(<UploadSection onParseResume={parse} resumeDocument={null} onToast={vi.fn()} onClear={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start import' }));
    expect(parse).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    await act(async () => {
      if (action === 'user cancellation') fireEvent.click(screen.getByRole('button', { name: 'Cancel import' }));
      else view.unmount();
    });
    if (action === 'user cancellation') {
      await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
      expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ event: 'cv_import_finished', outcome: 'failure', error_code: 'cancelled' });
    } else {
      expect(fetcher).not.toHaveBeenCalled();
    }
  } finally {
    useConsentStore.getState().setConsent('analyticsConsent', false);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
