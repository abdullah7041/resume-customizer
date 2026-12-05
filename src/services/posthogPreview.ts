export function isPostHogPreviewEnabled() {
  return import.meta.env.VITE_DEPLOY_CONTEXT === 'deploy-preview'
    && import.meta.env.VITE_POSTHOG_PREVIEW_ENABLED === 'true';
}
