# Watheq auto-fix runbook

A production Sentry issue alert calls the signed Netlify endpoint. The endpoint forwards allowlisted metadata to GitHub Actions. The worker claims the Sentry project and issue group, reproduces the problem with synthetic inputs and proposes one source patch with a regression test. An independent job checks the regression before and after the patch, then runs lint, types and the suite. A separate job creates a review PR. Bot branches are excluded from Netlify previews. A human merge authorizes a normal production release.

## Activate

1. On GitHub, enforce a PR ruleset on `main` with required CI and no bypass for the repair identity. Keep the environment `autofix` restricted to `main`. Verify the repair identity can write its branch and create PRs. The workflow stops when it cannot verify the PR rule.
2. Set repository variables `AUTOFIX_SENTRY_PROJECT` and `AUTOFIX_ENABLED=true`. In the `autofix` environment, set `AUTOFIX_PRODUCTION_ORIGIN=https://watheqai.app` and the credentials below. Keep the Netlify switch off until setup and review are complete.
3. In Sentry, add the **Alert Rule Action** for the custom internal integration to a dedicated production issue rule. Set the webhook to `https://watheqai.app/.netlify/functions/autofix-alert`. Cover new and recurring eligible issues. Keep the current email and Telegram alert actions. Confirm the integration uses the same project ID and signing secret as Netlify.
4. Set `AUTOFIX_ENABLED=true` in production Functions, confirm the deployed SHA via `/autofix-release.json`, and run the heartbeat. The heartbeat authenticates with the shared probe token and checks whether Netlify can read the repair workflow. It generates no model traffic. Netlify's separate watchdog sends one Telegram alert per stale heartbeat episode or repair that stays active for three hours.

| Scope | Settings | Rotation |
| --- | --- | --- |
| Netlify production Functions | `AUTOFIX_REPOSITORY`, `AUTOFIX_DISPATCH_TOKEN`, `AUTOFIX_SENTRY_PROJECT`, `AUTOFIX_SENTRY_SECRET` | Update the repository-scoped Actions read/write credential in Netlify, verify the heartbeat and revoke the old token. Rotate the Sentry integration client secret and update Netlify together. |
| GitHub environment `autofix` | `AUTOFIX_OPENROUTER_KEY`, `AUTOFIX_SENTRY_COMMENT_TOKEN` | Use a dedicated OpenRouter key with $5 monthly limit and BYOK included. Replace the key and revoke the old one after checking budget configuration. Use a project-scoped Sentry credential with issue comment permission. |
| GitHub environment `autofix` | Variable `AUTOFIX_APP_CLIENT_ID` and secret `AUTOFIX_APP_PRIVATE_KEY` | Install the private publisher App only on this repository with Contents and Pull requests read/write. Each publish job requests a short-lived token. Verify the replacement key before revoking the old one. |
| Both environments | `AUTOFIX_PROBE_TOKEN`, `AUTOFIX_TELEGRAM_TOKEN`, `AUTOFIX_TELEGRAM_CHAT` | Replace matching probe and bot values in both environments. Re-run heartbeat and verify receipt in the authorized chat. |
| Netlify watchdog | Existing Upstash REST URL and token | Rotate using the existing shared Redis procedure. Confirm the watchdog can read/write its alert markers. |

Keep the existing optional synthetic Supabase fixture secrets for the human-merged release check. Keep real customer content out of repair prompts, tests, Actions summaries, and notifications.

## Pause, recover, and diagnose

- Disable the Sentry action to stop new deliveries immediately. Set `AUTOFIX_ENABLED=false` in GitHub and Netlify, then redeploy so the Functions environment change takes effect. Cancel any queued or running repair and revoke the model key if a provider request is already in flight. The pause gate is checked at intake, before the model, and before publication.
- Correlate Sentry rule history, Netlify webhook logs and the issue-numbered repair run. A signed accepted webhook returns 202. A 204 can mean paused, unsupported event or wrong rule resource. A 401 means signature mismatch. A 503 means missing intake configuration or a dispatch failure. Compare GitHub's job summary with the Telegram delivery and Sentry diagnosis.
- GitHub tags under `autofix-claim/` enforce one automatic attempt per Sentry project and issue fingerprint group. Use **Re-run all jobs** once on the same run for a manual retry. Existing repair PRs suppress publication and at most three repair PRs can remain open. Terminal results under `autofix-result/` pause repairs after three consecutive failures. After correcting the cause, set `AUTOFIX_RESET_AFTER_RUN` to the latest reviewed run ID to reset the streak. Retain the tags so prior claims continue to deduplicate.
- For local qualification, run `python -B -m unittest discover -s scripts/autofix -p 'test_*.py'` and the **Autofix qualification** workflow. The qualification uses isolated fixtures and substitutes responses for external PR creation and Telegram.
- For live qualification, stage a known harmless defect and one approved synthetic issue in an isolated test setup. Exercise Sentry delivery, GitHub dispatch, actual PR creation, CI and Telegram receipt. Replay the same issue and confirm a duplicate decision. In the test setup, age the heartbeat past three hours and confirm one watchdog message across repeated checks. Verify a controlled failed repair posts a diagnosis. Close the synthetic PR after recording evidence.

[GitHub workflow queues](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) · [Sentry issue alert webhooks](https://docs.sentry.io/integrations/integration-platform/webhooks/issue-alerts/)

[Netlify environment variable changes](https://docs.netlify.com/build/environment-variables/get-started/)
