import { getPrivateSessionRevision } from '@/lib/auth/privateSession';
import { useConsentStore } from '@/lib/stores/consentStore';
import { maxFunnelDurationMs, type FunnelError, type FunnelEvent } from '@/types/productAnalytics';

export function isPostHogPreviewEnabled() {
  return import.meta.env.VITE_POSTHOG_PREVIEW_ENABLED === 'true';
}

const skip = () => {};
let flow: { id: string; expiresAt: number; revision: string } | undefined;
let flowRevision = 0;
let consentRevision = 0;

export function resetAnalyticsFlow() {
  flowRevision += 1;
  flow = undefined;
}

function resetConsentFlow() {
  consentRevision += 1;
  resetAnalyticsFlow();
}

useConsentStore.subscribe((state, previous) => {
  if (state.analyticsConsent !== previous.analyticsConsent) resetConsentFlow();
});

if (typeof window !== 'undefined' && isPostHogPreviewEnabled()) {
  window.addEventListener('storage', event => {
    if (event.storageArea !== window.localStorage
      || (event.key !== null && event.key !== useConsentStore.persist.getOptions().name)) return;
    resetConsentFlow();
    if (event.newValue === null) {
      if (useConsentStore.getState().analyticsConsent) useConsentStore.setState({ analyticsConsent: false });
    } else {
      void useConsentStore.persist.rehydrate();
    }
  });
}

function canCapture() {
  const dnt = navigator.doNotTrack ?? ('doNotTrack' in window ? window.doNotTrack : undefined);
  return isPostHogPreviewEnabled() && useConsentStore.getState().analyticsConsent
    && dnt !== '1' && dnt !== 'yes'
    && !('globalPrivacyControl' in navigator && navigator.globalPrivacyControl === true);
}

function createFlow(now: number, revision: string) {
  return { id: crypto.randomUUID(), expiresAt: now + maxFunnelDurationMs, revision };
}

export function startFunnelAttempt(event: FunnelEvent, language: string | undefined, scope: 'current' | 'new' | 'isolated' = 'current'): (error?: FunnelError) => void {
  try {
    if (!canCapture()) return skip;
    const locale = language?.toLowerCase().split('-')[0];
    if (locale !== 'ar' && locale !== 'en') return skip;
    const started = performance.now();
    const revision = getPrivateSessionRevision();
    const generation = flowRevision;
    const consent = consentRevision;
    const current = flow && flow.revision === revision && started < flow.expiresAt ? flow : undefined;
    const attemptFlow = (scope === 'current' && current) || createFlow(started, revision);
    if (scope === 'current') flow = attemptFlow;

    let finished = false;
    return (error) => {
      if (finished) return;
      finished = true;
      try {
        const ended = performance.now();
        if (consent !== consentRevision || !canCapture() || getPrivateSessionRevision() !== revision
          || (scope === 'current' && generation !== flowRevision)) return;
        const completedFlow = ended < attemptFlow.expiresAt ? attemptFlow : createFlow(ended, revision);
        if ((scope === 'new' && !error) || (scope === 'current' && flow === attemptFlow)) flow = completedFlow;
        void fetch('/.netlify/functions/product-analytics', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          keepalive: true,
          body: JSON.stringify({
            event, flow_id: completedFlow.id, locale,
            outcome: error ? 'failure' : 'success',
            duration_ms: Math.min(Math.round(ended - started), maxFunnelDurationMs),
            ...(error ? { error_code: error } : {}),
          }),
        }).catch(skip);
      } catch { /* Analytics must never interrupt the workflow. */ }
    };
  } catch {
    return skip;
  }
}
