import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PipelineSection } from '../components/sections/PipelineSection';
import { listJobApplications } from '../services/pipeline';

const context = vi.hoisted(() => ({ language: 'en', user: { id: 'user-123' } }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key, fallback) => fallback,
    i18n: context,
  }),
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    user: context.user,
  }),
}));

vi.mock('../services/analytics', () => ({
  analytics: {
    trackPipelineStatusUpdated: vi.fn(),
  },
}));

vi.mock('../services/pipeline', () => ({
  listJobApplications: vi.fn(),
  updateJobApplication: vi.fn(),
  deleteJobApplication: vi.fn(),
}));

describe('PipelineSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    context.language = 'en';
    listJobApplications.mockResolvedValue({
      data: [{
        id: 'job-123',
        user_id: 'user-123',
        company_name: 'Watheq AI',
        job_title: 'Data Analyst',
        job_description: 'Role description',
        job_url: null,
        location: null,
        employment_type: null,
        seniority: null,
        sector: null,
        match_score: 84,
        status: 'applied',
        resume_export_file_path: null,
        resume_export_file_name: null,
        notes: null,
        metadata: {},
        applied_at: '2026-05-01T00:00:00.000Z',
        outcome_at: null,
        outcome_source: 'user_confirmed',
        created_at: '2026-05-01T00:00:00.000Z',
        updated_at: '2026-05-01T00:00:00.000Z',
      }],
      error: null,
    });
  });

  it('shares a date formatter across jobs and updates it when the language changes', async () => {
    const updated = '2026-05-01T00:00:00.000Z';
    const options = { year: 'numeric', month: 'short', day: 'numeric' };
    const expected = (locale) => 'Updated: ' + new Date(updated).toLocaleDateString(locale, options);
    const english = expected('en-US');
    const arabic = expected('ar-SA');
    listJobApplications.mockResolvedValue({
      data: [updated, updated, 'invalid'].map((updated_at, id) => ({
        id: String(id), updated_at, status: 'saved', company_name: 'Example', job_title: 'Analyst',
      })),
      error: null,
    });

    const NativeDateTimeFormat = Intl.DateTimeFormat;
    const formatter = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...args) {
      return new NativeDateTimeFormat(...args);
    });
    try {
      const { rerender } = render(<PipelineSection />);
      expect(await screen.findAllByText(english)).toHaveLength(2);
      expect(screen.getByText('Updated: Invalid Date')).toBeInTheDocument();
      expect(formatter).toHaveBeenCalledTimes(1);

      context.language = 'ar';
      rerender(<PipelineSection />);
      expect(screen.getAllByText(arabic)).toHaveLength(2);
      expect(formatter).toHaveBeenCalledTimes(2);
    } finally {
      formatter.mockRestore();
    }
  });

  it('does not show interview as a pipeline status or quick update', async () => {
    render(<PipelineSection />);

    const statusSelect = await screen.findByDisplayValue('applied');
    const statusOptions = within(statusSelect).getAllByRole('option').map((option) => option.textContent);

    expect(statusOptions).toEqual(['saved', 'applied', 'offer', 'rejected', 'withdrawn']);
    expect(screen.queryByRole('button', { name: 'Interview' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Withdrawn' })).toBeInTheDocument();
  });
});
