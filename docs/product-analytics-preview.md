# Preview product analytics

## Capture and consent

Watheq sends three manual completion events through its same-origin Netlify relay. The PostHog preview flag prevents Mixpanel from initializing in that build. With the flag absent or false, the existing Mixpanel configuration remains in effect. This keeps the two systems from counting the same preview activity. The existing Mixpanel integration uses the shared analytics consent flag, Do Not Track, automatic pageviews and local storage. Upload records start and result, Optimize records completion and clarification metrics, and Templates records export clicks and results. The historical Mixpanel job-variant save-rate denominator still belongs to the Mixpanel dataset.

| Event | What counts |
| --- | --- |
| `cv_import_finished` | A single file or paste settles with a usable CV or a displayed failure, including explicit cancellation. A processed batch row has its own result and flow ID. Skipped rows never started. |
| `optimize_finished` | A current Optimize run succeeds or surfaces a terminal failure. Streaming, polling, and the safe legacy fallback are part of the same attempt. Pending status and dismissed clarification have no terminal result. A user retry or result check can produce its own terminal event. |
| `pdf_export_finished` | The main PDF route hands off a download or presents a terminal error. Choosing a recovery download or Retry PDF starts another attempt. Merely opening a review or confirmation, exporting DOCX, or handing off an HTML print dialog generates no PDF event. |

The browser requires analytics consent at start and completion, honors Do Not Track and Global Privacy Control, and sends without a referrer. Only its same-origin relay request can carry the access cookie needed by a protected preview. A random UUID is held in tab memory for a maximum of 30 minutes. A successful single import starts the funnel for the active CV. Changing the active CV, changing the private workspace, withdrawing consent or reloading prevents reuse. If a result arrives after its flow expires, capture uses a fresh ID and caps the duration at 30 minutes. Batch rows are measured individually and never become the active import funnel. The reporting unit is one temporary flow.

The relay rejects extra fields, unknown events, unsupported locales and unknown failure codes. It supplies the deployed Git SHA as `release`. The random flow ID becomes the Capture API's `distinct_id`. PostHog supplies the ingestion timestamp. Delivery runs in order within each flow with zero analytics retries. The relay returns 504 after a six-second upstream deadline and 502 for other transport failures or upstream rejection. The browser bounds its relay request at eight seconds. Pending sends are discarded after consent is withdrawn. Never use these counts as an audit trail.

### Capture example from the local stub

```json
{
  "api_key": "phc_local_stub",
  "event": "optimize_finished",
  "distinct_id": "b7d5ca93-deca-47ba-8b87-82fa4ed1d2bc",
  "properties": {
    "outcome": "failure",
    "locale": "ar",
    "duration_ms": 25,
    "release": "abcdef0123456789abcdef0123456789abcdef01",
    "error_code": "optimize_failed",
    "$process_person_profile": false,
    "$geoip_disable": true
  }
}
```

The example uses a stand-in UUID and duration. `api_key` is the project's ingestion credential and is added only by the relay. The browser and server use `fetch` directly, so the outgoing JSON has zero SDK-added fields and there is no browser SDK to load replay, autocapture, page views, exceptions or profiles. The relay builds a fresh outbound request. It sends no cookies, visitor IP, forwarding headers, referrer or browser user agent. PostHog may receive the relay's network IP at its edge. [PostHog Capture API](https://posthog.com/docs/api/capture) · [Anonymous event processing](https://posthog.com/docs/data/anonymous-vs-identified-events)

## Preview setup and disabling

- The browser enables PostHog only in a Netlify Deploy Preview build with the preview flag set. The server permits forwarding only from a Netlify Deploy Preview and refuses production even if its runtime switch is set. To qualify in a hosted preview, use a protected, synthetic-only preview with an approved, separate PostHog preview project and a spend limit. Set `VITE_POSTHOG_PREVIEW_ENABLED=true` for the preview build, and set `POSTHOG_PREVIEW_ENABLED=true`, `POSTHOG_PREVIEW_PROJECT_KEY`, and `POSTHOG_PREVIEW_REGION=eu` or `us` in the preview function environment. The `POSTHOG_PREVIEW_PROJECT_KEY` variable belongs only to functions.
- In PostHog, enable **Settings → Project → IP data capture configuration → Discard client IP data**. Separately disable the **GeoIP enrichment** transformation. GeoIP can otherwise enrich an event before PostHog discards the raw IP. Keep replay, autocapture, pageview capture, person profiles, and error tracking disabled in the preview project. Verify a stored synthetic event has no IP or location fields before using preview totals. [PostHog data storage controls](https://posthog.com/docs/privacy/data-storage) · [PostHog data collection controls](https://posthog.com/docs/privacy/data-collection)
- A user can decline on the consent banner or uncheck **Allow optional product analytics** on the preview's Privacy Policy page. To stop preview forwarding, unset or set `POSTHOG_PREVIEW_ENABLED=false` and apply the Netlify configuration. To stop browser sends, rebuild with `VITE_POSTHOG_PREVIEW_ENABLED` unset or false. That build returns to the existing Mixpanel behavior. To turn off both providers in a build, also leave the existing VITE_MIXPANEL_TOKEN unset.

## Reports

Create a Funnels insight with the steps `cv_import_finished` → `optimize_finished` → `pdf_export_finished`. Filter all three steps to `outcome = success`, select **Sequential** and use a 30-minute conversion window. Allow other events between steps so a failed Optimize followed by a successful retry still converts. The PostHog distinct ID is the flow key. Report conversion relative to successful imports. [PostHog Funnels](https://posthog.com/docs/product-analytics/funnels)

For failures, use event counts by event, bounded code and release. Use the same reporting time range for all releases under comparison.

```sql
SELECT event, properties.error_code AS error_code, properties.release AS release, count() AS failures
FROM events
WHERE timestamp >= now() - INTERVAL 7 DAY
  AND event IN ('cv_import_finished', 'optimize_finished', 'pdf_export_finished')
  AND properties.outcome = 'failure'
GROUP BY event, error_code, release
ORDER BY failures DESC
```

## Local qualification

```powershell
npm run test -- --run src/services/productAnalytics.test.ts src/services/analytics.init.test.ts src/__tests__/MainContent.test.jsx src/__tests__/TemplatesSection.test.jsx src/components/sections/UploadSection.paste.test.tsx
```

The synthetic Arabic journey drives Upload, the application's Optimize handler and Retry button, and Templates PDF download. The parser, device storage, optimization provider, PDF renderer/text check, download handoff and credits context use local test doubles. The actual analytics relay serializes its outbound request to a local capture stub. The same journey runs with capture enabled, browser sends disabled and the PostHog request failing. No live PostHog ingestion, real debit, or Arabic PDF reader fidelity is established by these checks.

| Mode | Requests to capture stub | App and credit assertions |
| --- | ---: | --- |
| Enabled | Four on one flow ID, in order: import success, Optimize failure, Optimize success, PDF success | One parse, one device save, one PDF handoff. No balance update for the failed attempt. One balance update to the returned synthetic 93 on success. |
| Disabled | Zero | Same results and balance behavior. |
| Capture unavailable | Four attempted sends, all rejected by the stub | Same results and balance behavior. The app did not retry analytics. |

In each run, the user invoked Optimize twice. The retry encountered one safe internal fallback and still produced a single success event. Assertions compared the exact outgoing JSON and checked for synthetic CV and job text, email, model output, account ID, filename, raw error, session and auth markers, and visitor IP. Lint, frontend and function type checks, translation validation, and 582 affected tests passed. Two affected tests were skipped.

## Live PostHog smoke on December 5, 2026

A 3.5-second simulated upstream response reproduced the old relay's 502. The regression test now checks slow delivery and the distinct 504 returned after the new deadline. Lint, frontend and Netlify type checks, and 11 focused tests passed.

The local relay at `bc6a99a` sent one synthetic flow to the isolated US PostHog project. The first capture took 4.3 seconds with artificial latency. All four relay responses were 204, and PostHog Activity showed exactly four stored rows for the same random flow ID. The stored Optimize failure showed locale `ar`, code `optimize_failed`, the expected release, GeoIP disabled, and person processing off. PostHog added its timestamp. The visible property list contained no IP, location, URL, or referrer.

This verified the local relay against live PostHog. The existing Watheq Netlify project's preview visibility was public, so no hosted Watheq preview was created.
