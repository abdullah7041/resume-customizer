import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PipelineSection } from '@/components/sections/PipelineSection';
import { listJobApplications, updateJobApplication } from '@/services/pipeline';

let user = { id: 'user-123' };
const translate = vi.fn((_key, fallback) => fallback);
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: translate, i18n: { language: 'en' } }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user }) }));
vi.mock('@/services/analytics', () => ({ analytics: { trackPipelineStatusUpdated: vi.fn() } }));
vi.mock('@/services/pipeline', () => ({
  listJobApplications: vi.fn(),
  updateJobApplication: vi.fn(),
  deleteJobApplication: vi.fn(),
}));

const first = { id: 'a', status: 'saved', updated_at: '2026-05-01', notes: 'First note' };
const second = { ...first, id: 'b', notes: 'Second note' };
const editor = () => screen.getByRole('textbox');
const typeNote = (value) => fireEvent.change(editor(), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

describe('Pipeline notes', () => {
  let view;

  beforeEach(async () => {
    vi.clearAllMocks();
    listJobApplications.mockResolvedValue({ data: [first, second], error: null });
    view = render(<PipelineSection />);
    const [edit] = await screen.findAllByRole('button', { name: 'Edit notes' });
    fireEvent.click(edit);
  });

  it('preserves the draft when a session refresh reloads jobs for the same user', async () => {
    typeNote('Unfinished');
    user = { ...user };
    view.rerender(<PipelineSection />);
    expect(await screen.findByRole('textbox')).toHaveValue('Unfinished');
    expect(listJobApplications).toHaveBeenCalledTimes(2);
    expect(updateJobApplication).not.toHaveBeenCalled();
  });

  it('closes the unchanged draft if a save finishes after a refresh', async () => {
    let finish;
    updateJobApplication.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    typeNote('Submitted');
    save();
    user = { ...user };
    view.rerender(<PipelineSection />);
    expect(await screen.findByRole('textbox')).toHaveValue('Submitted');
    await act(async () => { finish({ data: { ...first, notes: 'Submitted' }, error: null }); });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByText('Submitted')).toBeInTheDocument();
  });

  it('edits locally without rendering status options or writing to the server', () => {
    translate.mockClear();
    typeNote('م');
    typeNote('ملاحظة');
    expect(editor()).toHaveValue('ملاحظة');
    expect(translate).not.toHaveBeenCalledWith('pipeline.statusLabel', 'Application status');
    expect(updateJobApplication).not.toHaveBeenCalled();
  });

  it('resets on Edit, switches jobs and discards cancelled changes', () => {
    const [editFirst, editSecond] = screen.getAllByRole('button', { name: 'Edit notes' });
    typeNote('Discard');
    fireEvent.click(editFirst);
    expect(editor()).toHaveValue(first.notes);
    typeNote('Discard too');
    fireEvent.click(editSecond);
    expect(editor()).toHaveValue(second.notes);
    typeNote('Discard again');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.click(editSecond);
    expect(editor()).toHaveValue(second.notes);
    expect(updateJobApplication).not.toHaveBeenCalled();
  });

  it('preserves edits across status changes and a failed save, then retries the exact text', async () => {
    const job = { ...first, status: 'offer' };
    const notes = ' ملاحظة\nNext step ';
    updateJobApplication
      .mockResolvedValueOnce({ data: job, error: null })
      .mockResolvedValueOnce({ data: null, error: 'offline' })
      .mockResolvedValueOnce({ data: { ...job, notes }, error: null });
    typeNote(notes);
    await act(async () => {
      fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'offer' } });
    });
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('offer');
    expect(editor()).toHaveValue(notes);
    await act(async () => { save(); });
    expect(editor()).toHaveValue(notes);
    await act(async () => { save(); });
    expect(updateJobApplication.mock.calls).toEqual([
      ['a', { status: 'offer' }], ['a', { notes }], ['a', { notes }],
    ]);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByText('ملاحظة Next step')).toBeInTheDocument();
  });

  it.each(['same', 'other', 'reopened'])('keeps a newer draft after a slow save (%s job)', async (target) => {
    let finish;
    updateJobApplication.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    typeNote('Submitted');
    save();
    const [editFirst, editSecond] = screen.getAllByRole('button', { name: 'Edit notes' });
    if (target === 'other') fireEvent.click(editSecond);
    if (target === 'reopened') fireEvent.click(editFirst);
    const draft = target === 'reopened' ? 'Submitted' : 'Newer draft';
    typeNote(draft);
    await act(async () => { finish({ data: { ...first, notes: 'Submitted' }, error: null }); });
    expect(editor()).toHaveValue(draft);
    expect(updateJobApplication.mock.calls).toEqual([['a', { notes: 'Submitted' }]]);
  });
});
