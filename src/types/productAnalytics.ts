export const funnelEvents = ['cv_import_finished', 'optimize_finished', 'pdf_export_finished'] as const;
export const funnelErrors = [
  'cancelled', 'invalid_input', 'library_full', 'unreadable', 'auth_required', 'import_failed',
  'no_verified_edits', 'result_unconfirmed', 'rate_limited', 'timeout', 'optimize_failed',
  'preflight_failed', 'review_required', 'unsupported', 'renderer_busy', 'empty_pdf', 'text_unverified', 'export_failed',
] as const;
export const maxFunnelDurationMs = 30 * 60 * 1000;

export type FunnelEvent = typeof funnelEvents[number];
export type FunnelError = typeof funnelErrors[number];
