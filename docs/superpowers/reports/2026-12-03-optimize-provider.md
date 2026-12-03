# Optimize provider qualification, December 3, 2026

The published release `87743267d426ad26a7f2282347df77b0cad4442c` requested `google/gemini-2.5-flash` with provider fallback disabled. The OpenRouter inventory listed zero endpoints. In the released executor a provider refusal without output was classified as a validation failure. A production event on this release had the provider stage and before-charge recovery tag. The event did not identify the upstream HTTP status or an individual attempt. [OpenRouter endpoint inventory](https://openrouter.ai/api/v1/models/google/gemini-2.5-flash/endpoints)

This branch uses `google/gemini-3.5-flash-lite` for the two Optimize contracts. The registry already included it as an evaluation candidate. OpenRouter listed six endpoints and the isolated request used structured output with parameter support required. Both routes retain the existing validation, evidence checks, deadline and maximum of one corrective attempt. [Replacement endpoint inventory](https://openrouter.ai/api/v1/models/google/gemini-3.5-flash-lite/endpoints)

One synthetic Arabic operations CV and a Riyadh job requiring weekly Excel reporting produced a schema-valid first response. OpenRouter reported 1,197 prompt tokens, 1,562 completion tokens and USD 0.0042641. The evidence check rejected one wrong-target edit. Two proposed edits added analysis/evaluation duties beyond the source. Candidate review remains necessary. The role's preferred Power BI skill must stay out of the CV.

This sample qualifies transport and validation for review. It gives no population-level rewrite-quality estimate. Other features still using the old Flash ID need their own qualification. Keep promotion on hold pending the owner-approved exact-release customer flow and credit check.
