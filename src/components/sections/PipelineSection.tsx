import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Briefcase, Trash2, Loader2, MessageSquare, ChevronDown, Clock, ExternalLink, MapPin } from 'lucide-react';
import { GlassCard } from '../ui/GlassCard';
import { GlassButton } from '../ui/GlassButton';
import { useAuth } from '../../hooks/useAuth';
import { analytics } from '../../services/analytics';
import {
  listJobApplications,
  updateJobApplication,
  deleteJobApplication,
} from '../../services/pipeline';
import type { JobApplication, JobApplicationStatus } from '../../types/pipeline';

const STATUS_OPTIONS: JobApplicationStatus[] = [
  'saved',
  'applied',
  'offer',
  'rejected',
  'withdrawn',
];

function createDateFormatter(locale: string) {
  try {
    const formatter = new Intl.DateTimeFormat(locale === 'ar' ? 'ar-SA' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
    return (dateString: string) => {
      const date = new Date(dateString);
      return Number.isNaN(date.getTime()) ? date.toString() : formatter.format(date);
    };
  } catch {
    return (dateString: string) => dateString;
  }
}

function isOlderThanDays(dateString: string, days: number) {
  const date = new Date(dateString);
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return date < cutoff;
}

export function PipelineSection() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [jobs, setJobs] = useState<JobApplication[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [_error, setError] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [notesEditor, setNotesEditor] = useState<{ id: string; revision: number } | null>(null);
  const editingNotesId = notesEditor?.id;
  // Typing should not render all jobs. Keep the draft through a temporary loading screen.
  const notesDraft = useRef('');
  const restoreDraft = useCallback((input: HTMLTextAreaElement | null) => {
    if (input) input.value = notesDraft.current;
  }, []);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  /**
   * Which saved job currently has its description expanded.
   *
   * The pipeline stored the full posting all along — job_description, job_url and
   * location are all written by the Job Feed's save and by SaveJobToPipelineCard —
   * and then rendered none of them. A tracker showing only a company and a title
   * reads as though the posting was never saved, which is exactly how it was
   * reported. The data was there; the card was not showing it.
   */
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);

  const locale = i18n.language;
  const formatDate = useMemo(() => createDateFormatter(locale), [locale]);

  const loadJobs = useCallback(async () => {
    if (!user) return;
    setIsLoading(true);
    setError(null);
    const { data, error: loadError } = await listJobApplications();
    setIsLoading(false);
    if (loadError) {
      setError(loadError);
      return;
    }
    setJobs(data);
  }, [user]);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  const appliedJobsNeedingUpdate = useMemo(() => {
    return jobs.filter((j) => j.status === 'applied' && isOlderThanDays(j.updated_at || j.applied_at || j.created_at, 7));
  }, [jobs]);

  const handleStatusChange = async (job: JobApplication, newStatus: JobApplicationStatus) => {
    setUpdatingStatusId(job.id);
    analytics.trackPipelineStatusUpdated(newStatus);
    const { data, error: updateError } = await updateJobApplication(job.id, { status: newStatus });
    setUpdatingStatusId(null);
    if (updateError || !data) {
      setError(t('pipeline.updateFailed', 'Failed to update job'));
      return;
    }
    setJobs((prev) => prev.map((j) => (j.id === job.id ? data : j)));
  };

  const handleUpdateNotes = async (job: JobApplication) => {
    const notes = notesDraft.current;
    const { data, error: updateError } = await updateJobApplication(job.id, { notes });
    if (updateError || !data) {
      setError(t('pipeline.updateFailed', 'Failed to update job'));
      return;
    }
    setJobs((prev) => prev.map((j) => (j.id === job.id ? data : j)));
    // A slow save must not dismiss a newer draft.
    if (notesDraft.current === notes) {
      setNotesEditor((current) => current === notesEditor ? null : current);
    }
  };

  const handleDelete = async (id: string) => {
    const { error: deleteError } = await deleteJobApplication(id);
    if (deleteError) {
      setError(t('pipeline.deleteFailed', 'Failed to delete job'));
      return;
    }
    setJobs((prev) => prev.filter((j) => j.id !== id));
    setDeleteConfirmId(null);
  };

  const handleQuickUpdate = async (job: JobApplication, newStatus: JobApplicationStatus) => {
    await handleStatusChange(job, newStatus);
  };

  if (!user) {
    return (
      <GlassCard className="flex flex-col items-center justify-center py-12">
        <Briefcase className="w-10 h-10 text-gray-400 mb-4" />
        <p className="text-sm text-gray-500 text-center">
          {t('pipeline.signInToSave', 'Sign in to save this job')}
        </p>
      </GlassCard>
    );
  }

  if (isLoading) {
    return (
      <GlassCard className="flex items-center justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-500" />
      </GlassCard>
    );
  }

  return (
    <div className="space-y-4">
      {appliedJobsNeedingUpdate.length > 0 && (
        <GlassCard className="bg-amber-500/5 border-amber-500/20">
          <div className="flex items-center gap-2 mb-3">
            <Clock className="w-4 h-4 text-amber-500" />
            <h4 className="text-sm font-semibold text-amber-700 dark:text-amber-300">
              {t('pipeline.anyUpdatePrompt', 'Any update?')}
            </h4>
          </div>
          <div className="space-y-2">
            {appliedJobsNeedingUpdate.slice(0, 3).map((job) => (
              <div key={job.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="truncate text-gray-700 dark:text-gray-300">
                  {job.company_name || t('pipeline.unknownCompany', 'Unknown company')} — {job.job_title || t('pipeline.untitledRole', 'Untitled role')}
                </span>
                <div className="flex gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleQuickUpdate(job, 'rejected')}
                    className="px-2 py-1 rounded-md text-xs bg-rose-500/10 text-rose-600 dark:text-rose-300 hover:bg-rose-500/20 transition-colors"
                  >
                    {t('pipeline.updateToRejected', 'Rejected')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickUpdate(job, 'offer')}
                    className="px-2 py-1 rounded-md text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 hover:bg-emerald-500/20 transition-colors"
                  >
                    {t('pipeline.updateToOffer', 'Offer')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickUpdate(job, 'withdrawn')}
                    className="px-2 py-1 rounded-md text-xs bg-teal-500/10 text-teal-700 dark:text-teal-300 hover:bg-teal-500/20 transition-colors"
                  >
                    {t('pipeline.updateToWithdrawn', 'Withdrawn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickUpdate(job, 'applied')}
                    className="px-2 py-1 rounded-md text-xs bg-gray-500/10 text-gray-600 dark:text-gray-300 hover:bg-gray-500/20 transition-colors"
                  >
                    {t('pipeline.noUpdate', 'No update')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </GlassCard>
      )}

      {jobs.length === 0 ? (
        <GlassCard className="flex flex-col items-center justify-center py-12">
          <Briefcase className="w-10 h-10 text-gray-400 mb-4" />
          <p className="text-sm text-gray-500 text-center max-w-xs">
            {t('pipeline.emptyState', 'No jobs saved yet. Run a match analysis and save jobs to track your applications.')}
          </p>
          {/* This tab opens before a CV exists, and running a match does not — so
              the only route named above is one such a user cannot take. Saving
              from the Job Feed needs no resume at all. */}
          <p className="mt-2 text-sm text-gray-500 text-center max-w-xs">
            {t('pipeline.emptyStateFeed', 'You can also save roles straight from the Job Feed, before uploading anything.')}
          </p>
        </GlassCard>
      ) : (
        <div className="space-y-3">
          {jobs.map((job) => (
            <GlassCard key={job.id} padding="md">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <h4 className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                    {job.company_name || t('pipeline.unknownCompany', 'Unknown company')}
                  </h4>
                  <p className="text-xs text-gray-500 truncate">
                    {job.job_title || t('pipeline.untitledRole', 'Untitled role')}
                  </p>
                  {job.location && (
                    <p className="mt-1 flex items-center gap-1 text-xs text-gray-500">
                      <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">{job.location}</span>
                    </p>
                  )}
                  {job.match_score != null && (
                    <p className="text-xs text-emerald-500 mt-1">
                      {t('pipeline.matchScore', 'Match Score')}: {job.match_score}%
                    </p>
                  )}
                  {job.job_url && (
                    <a
                      href={job.job_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex min-h-10 items-center gap-1.5 text-xs font-medium text-emerald-600 transition-colors hover:underline dark:text-emerald-400"
                    >
                      {t('pipeline.viewPosting', 'View posting')}
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className="relative">
                    <select
                      value={job.status}
                      aria-label={t('pipeline.statusLabel', 'Application status')}
                      onChange={(e) => handleStatusChange(job, e.target.value as JobApplicationStatus)}
                      disabled={updatingStatusId === job.id}
                      className="appearance-none bg-gray-100 dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-3 py-1.5 pr-7 text-xs font-medium text-gray-700 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 disabled:opacity-50"
                    >
                      {STATUS_OPTIONS.map((s) => (
                        // Native dropdown popups ignore the trigger's classes;
                        // without explicit colors the list rendered near-white
                        // text on a white popup in dark mode.
                        <option key={s} value={s} className="bg-white text-gray-900 dark:bg-gray-900 dark:text-gray-100">
                          {t("pipeline." + s, s)}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-3 h-3 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400" />
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      notesDraft.current = job.notes ?? '';
                      // A second Edit on the same job also resets its textarea.
                      setNotesEditor((previous) => ({ id: job.id, revision: (previous?.revision ?? 0) + 1 }));
                    }}
                    className="p-1.5 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors"
                    title={t('pipeline.editNotes', 'Edit notes')}
                    aria-label={t('pipeline.editNotes', 'Edit notes')}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setDeleteConfirmId(job.id)}
                    className="p-1.5 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 hover:text-rose-600 transition-colors"
                    title={t('pipeline.deleteJob', 'Delete')}
                    aria-label={t('pipeline.deleteJob', 'Delete')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {notesEditor?.id === job.id && (
                <div className="mt-3 space-y-2">
                  <textarea
                    key={notesEditor.revision}
                    ref={restoreDraft}
                    onChange={(event) => { notesDraft.current = event.currentTarget.value; }}
                    placeholder={t('pipeline.addNotes', 'Add notes...')}
                    rows={2}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-white/5 text-sm text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 resize-none"
                  />
                  <div className="flex gap-2">
                    <GlassButton variant="secondary" size="sm" onClick={() => handleUpdateNotes(job)}>
                      {t('common.save', 'Save')}
                    </GlassButton>
                    <GlassButton variant="ghost" size="sm" onClick={() => setNotesEditor(null)}>
                      {t('common.cancel', 'Cancel')}
                    </GlassButton>
                  </div>
                </div>
              )}

              {job.job_description?.trim() && (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => setExpandedJobId((previous) => (previous === job.id ? null : job.id))}
                    aria-expanded={expandedJobId === job.id}
                    className="inline-flex min-h-10 items-center gap-1 text-xs font-medium text-gray-600 transition-colors hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
                  >
                    {expandedJobId === job.id
                      ? t('pipeline.hideDescription', 'Hide job description')
                      : t('pipeline.showDescription', 'Show job description')}
                    <ChevronDown
                      className={`w-3 h-3 transition-transform ${expandedJobId === job.id ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                  {expandedJobId === job.id && (
                    <p className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-xs leading-relaxed text-gray-700 dark:bg-white/5 dark:text-gray-300">
                      {job.job_description}
                    </p>
                  )}
                </div>
              )}

              {job.notes && editingNotesId !== job.id && (
                <p className="mt-2 text-xs text-gray-500 italic">{job.notes}</p>
              )}

              <p className="mt-2 text-[10px] text-gray-400">
                {t('common.updated', 'Updated')}: {formatDate(job.updated_at)}
              </p>

              {deleteConfirmId === job.id && (
                <div className="mt-3 p-3 bg-rose-500/5 border border-rose-500/20 rounded-lg">
                  <p className="text-sm text-rose-700 dark:text-rose-300 font-medium">
                    {t('pipeline.confirmDelete', 'Delete this job?')}
                  </p>
                  <p className="text-xs text-rose-600 dark:text-rose-400 mt-1">
                    {t('pipeline.confirmDeleteDesc', 'This will remove the job from your pipeline. This action cannot be undone.')}
                  </p>
                  <div className="flex gap-2 mt-2">
                    <GlassButton variant="primary" size="sm" className="bg-rose-500 hover:bg-rose-600 text-white" onClick={() => handleDelete(job.id)}>
                      {t('common.delete', 'Delete')}
                    </GlassButton>
                    <GlassButton variant="ghost" size="sm" onClick={() => setDeleteConfirmId(null)}>
                      {t('common.cancel', 'Cancel')}
                    </GlassButton>
                  </div>
                </div>
              )}
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}


