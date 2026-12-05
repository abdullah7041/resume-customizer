# Watheq Autofix qualification, December 4, 2026

The scheduled heartbeat stopped before sending its GET. `vars.AUTOFIX_ENABLED` resolved to an empty string. The repository and the `autofix` environment both lacked that variable. The unscoped claim job also needs the repository variable. The environment listed the origin variable and probe secret by name. [Heartbeat run 47284718061](https://github.com/abdullah7041/resume-customizer/actions/runs/47284718061)

## Public fixture result

The [hosted qualification](https://github.com/abdullah7041/watheq-autofix-qualification/actions/runs/47398083194) passed at fixture SHA `6adb14264713e9c058c4baf89c421af93ca9de4d`. The public repository used a small synthetic Optimize implementation. The full historical application regression ran locally as recorded below. The repair container received a deterministic candidate, and both budget responses and provider HTTP responses were simulated. GitHub dispatch, the Docker verifier, artifact handoff and PR creation ran against the actual sandbox. Every signed POST returned HTTP 202.

| Incident | Decision | Matching PRs |
|---|---|---|
| [Reproduced 163](https://github.com/abdullah7041/watheq-autofix-qualification/actions/runs/47398424247) | Expected red assertion followed by green, publisher created [draft PR 1](https://github.com/abdullah7041/watheq-autofix-qualification/pull/1) | 1 |
| [Byte-identical replay](https://github.com/abdullah7041/watheq-autofix-qualification/actions/runs/47398808660) | Existing PR, publisher skipped | 1 |
| [Unreproduced 164](https://github.com/abdullah7041/watheq-autofix-qualification/actions/runs/47398867017) | Publisher skipped | 0 |
| [Ineffective 165](https://github.com/abdullah7041/watheq-autofix-qualification/actions/runs/47399109593) | Independent verification failed, publisher skipped | 0 |
| [Exhausted budget](https://github.com/abdullah7041/watheq-autofix-qualification/actions/runs/47398120591) and [unconfirmed budget](https://github.com/abdullah7041/watheq-autofix-qualification/actions/runs/47398268670) | Repair agent and publisher skipped | 0 each |

GitHub reported one PR across all states, authored by `github-actions[bot]`, open as a draft and unmerged. Sandbox main required one code-owner approval with an empty bypass list. Production credentials, a live provider, live agent patch generation, merge and deployment were outside this synthetic qualification.

## December 5 review verification

At Watheq commit `1eb9dc6`, the heartbeat checks GitHub's workflow state and validates the numeric Sentry project ID. The verifier matches each failed assertion to the same passing case. The publisher recovers an existing draft after a lost response and preserves an acknowledged PR URL when draft confirmation is unavailable.

A [read-only fixture run](https://github.com/abdullah7041/watheq-autofix-qualification/actions/runs/47507723985) verified the existing PR patch again in independent Docker containers and recovered its URL with read-only GitHub permissions. The sandbox still contained exactly one open draft. Production activation and autonomous model-generated repairs remain unverified.

## Synthetic Optimize trace

The same Vitest file, `netlify/functions/__tests__/autofix-163.test.ts`, ran in separate worktrees. The test intercepted provider HTTP and supplied synthetic data. The second assertion exercised the Optimize worker with a stubbed authenticated account and debit function.

| Observation | Historical release 8774326 | Fixed release 647bb28 |
|---|---|---|
| Selected Flash route | google/gemini-2.5-flash | google/gemini-3.5-flash-lite |
| Retired route returns 404, successor returns structured output | Route assertion failed | Route and schema validation passed |
| Every route returns 404 | AI_CONTRACT_VALIDATION_FAILED | AI_PROVIDER_ERROR, provider stage, before-charge |
| Debit calls for refused request | 0 | 0 |
| Focused regression | 2 assertions failed in 2 tests | 2 tests passed |

To reproduce, place that same test file at the same path in isolated worktrees of the two revisions and run `node node_modules/vitest/vitest.mjs run netlify/functions/__tests__/autofix-163.test.ts` in each. [Optimize fix and historical incident](https://github.com/abdullah7041/resume-customizer/pull/163)

## Intake and publication

A loopback HTTP client signed the synthetic Optimize alert and sent identical bytes and signature twice to Watheq's intake handler. The local GitHub transport double observed the workflow dispatch POST both times and returned 204. The handler returned 202 both times. A simulated GitHub 403 produced intake 503. This qualifies local signing, filtering, dispatch request construction and failure propagation.

The approved private target was `abdullah7041/watheq-autofix-qualification`. GitHub returned HTTP 403 for both rulesets and branch protection on an existing private repository under that owner, explicitly requiring an upgrade or public visibility. The current GitHub session could not read metered usage. Qualification stopped before private repository creation, paid changes or dispatch. The host also lacked a usable Docker runner for the independent verification job.

At the end of the private rehearsal the hosted run and PR counts were outstanding. Production configuration, merge and deployment were outside this run.

## Standalone sandbox, local rehearsal

The local sandbox seed `a278a6b` has no Git remote. Its manual driver checks the claim, repair, verify, publish and report jobs for six signed submissions. The two budget failures precede the successful incident so the unchanged three-failure circuit stays armed throughout. The success and its identical replay are followed by an unreproduced case and an ineffective patch. Only the hosted run can establish the resulting GitHub PR counts.

- The production budget evaluator returned `ready`, `budget_exhausted` and `budget_unconfirmed` from the synthetic key responses.
- The unreproduced case left the checkout clean. The ineffective patch failed both regression tests. The valid candidate passed both, and the trusted collector emitted one test patch and one source patch.
- The repaired sandbox passed lint, both TypeScript projects, the two targeted regression tests and 110 companion Optimize tests locally.
- The actual publication script pushed its repair branch to a local bare remote. The GitHub CLI double observed one draft creation request, and the generated body contained the run link, fixture SHA and red/green evidence. The fixture main SHA stayed unchanged. The subsequent public fixture run exercised the Docker verifier, GitHub publisher and replay and failure controls.
