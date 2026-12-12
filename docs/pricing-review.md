# Watheq pricing review

## Preview locally

Use the review worktree with its existing dependencies. Run this block in two PowerShell windows. Use synthetic data only and keep live keys and .env files out of the checkout.

```powershell
Set-Location 'C:\Users\NoteBook Pc\.codex\worktrees\pricing-page-redesign\resume-customizer'
$env:VITE_SUPABASE_URL='https://example.invalid'
$env:VITE_SUPABASE_ANON_KEY='synthetic-local'
$env:GEIDEA_PAYMENTS_ENABLED='true'
$env:GEIDEA_ENVIRONMENT='sandbox'

```

In the first window run `node --import tsx scripts/functions-server.ts`. In the second run `npm run dev -- --host 127.0.0.1 --port 5364 --strictPort`. The first command serves the existing local functions on port 9999. No identity, model or merchant credentials are needed to inspect signed-out screens. Set `$env:GEIDEA_PAYMENTS_ENABLED='false'` in both windows and restart both to inspect the unavailable state. This switch only affects those shells.

- [Arabic pricing](http://127.0.0.1:5364/ar/pricing) and [English pricing](http://127.0.0.1:5364/en/pricing). [Default pricing](http://127.0.0.1:5364/pricing) redirects to Arabic.
- [Arabic checkout](http://127.0.0.1:5364/checkout?pack=extra-100&lang=ar) and [English checkout](http://127.0.0.1:5364/checkout?pack=extra-100&lang=en)
- [Homepage comparison](http://127.0.0.1:5364/#mj2-pricing) and [CV demonstration](http://127.0.0.1:5364/#mj2-demo)
- Inspect the raw body with `curl.exe -s http://127.0.0.1:5364/en/pricing` and repeat in Arabic. Compare the visible table, language, canonical and JSON-LD. The standalone page renders the demo introduction and links to the existing interactive example.

## Metering inventory

| Action | Account behavior |
| --- | --- |
| CV upload and parsing | 0 credits. File, abuse and guest limits still apply. |
| Match, optional all-edit verification, assessment refresh | 2 per new billed run. A matching saved result can be reused. A refresh receipt prevents replay of the same request with the same input. |
| Applied edits | First eligible applied-edit verification per job is free. Later requests use the matching rate. The server decides eligibility. If the server declines a check shown as free, the user sees the paid price and must confirm again before a debit. |
| Tailor or generate again | 5 per new run. No automatic billable follow-up. A score estimate remains unverified until an actual result exists. |
| Bulk matches | Per new CV and job pairing at the matching rate. No flat bundle. |
| Cover letter, interview questions, Vision 2030 | 4, 3, 2 respectively per new generation. Saved results can be reopened without a new charge. |
| Truth Check and single bullet refinement | No credit debit. Sign-in and independent request limits apply. |
| PDF, DOCX and comparison report | No credit debit. Export and format restrictions still apply. |
| Guest preview | A limited preview separate from account credits. No promise of a recurring guest allowance. |

One match and one tailoring run use 7. Adding one cover letter and one question set brings that to 14. Adding Vision analysis makes 16. Counts exclude other balances and any optional re-run.

## Ledger evidence and owner decisions

The isolated PGlite run used repository SQL, synthetic accounts and no production database. Initial pending accounts received 0, reduced accounts 5 and eligible accounts 20. The daily job is scheduled for 23:00 UTC and selects accounts more than 30 days past the last reset. It replaces free credits with 20 and keeps purchases. It does not reapply initial grant checks.

- Pending, failed and cancelled states issued no credits. Two verified purchases gave 200. Duplicate or older events did not regrant. A sandbox success added zero spendable credits.
- A 109-credit debit used 3 free, 100 from the first lot and 6 from the second. Replaying restoration returned those amounts once. Resets preserved 200 paid and replaced free with 20. Partial and full monetary refunds limited later restoration. Refund before success, duplicate refunds and stale callbacks did not create new entitlements.
- One assessment receipt debited 2 once on retry and rejected changed input. Only display a restoration message when the server confirms an actual restoration. Check failure and support procedures for each action before promising universal recovery.
- **Owner decision needed.** A pending account overdue for reset received 20 and then another 20 on verification. A 5-credit free debit restored after reset produced 25 free. Confirm intended behavior for these two cases. No ledger rules or migrations changed.

## Reader sessions

Recruit ten independent readers, five Arabic and five English. Use their preferred language in a clean session with a synthetic CV and job ad. Show the page without coaching. Record the first unassisted answer before asking follow-ups. Never collect a CV, job ad, login or payment data. Stop before real sign-in or payment.

| English prompts | أسئلة الجلسة بالعربية |
| --- | --- |
| What can you do for free, and what would you need to start? | ما الذي يمكنك فعله مجانًا؟ وماذا تحتاج لتبدأ؟ |
| If you choose the extra pack, what will you pay now and later? | إذا اخترت الباقة الإضافية، فكم ستدفع الآن ولاحقًا؟ |
| What happens to unused credits in each balance? Which balance is used first? | ماذا يحدث للرصيد المتبقي من كل نوع؟ وأي رصيد يُستخدم أولًا؟ |
| How much credit would it take to match and tailor your CV for one job? | كم رصيدًا تحتاج لمطابقة سيرتك وتخصيصها لوظيفة واحدة؟ |
| How many jobs could you do that for with each offer on its own? What changes if you add a cover letter and interview questions? | كم وظيفة يغطيها كل عرض بمفرده؟ وكيف يتغيّر العدد إذا أضفت خطاب تقديم وأسئلة مقابلة؟ |
| Where would you go to start, buy, or ask for a refund? What happens if buying is unavailable? | أين تبدأ المطابقة أو تشتري الرصيد أو تطلب استرداد المبلغ؟ وماذا تفعل إذا تعذّر الشراء؟ |

**Pass target** — At least 8 of 10 readers independently identify all four facts. SAR 29 once without renewal, purchased credits never expire, matching plus tailoring costs 7, and the balances alone cover 2 versus 14 jobs. Record counts by locale and note errors separately. The extended example covers 1 versus 7 jobs. No reader results have been collected.

## Funnel definitions

Baseline and compare the same offer and price by locale, availability and page version. Use consenting sessions for screen transitions and deduplicated server records for money. This is a measurement plan. No new tracking is enabled.

1. Count the first visible comparison per session as a pricing view.
2. Count a free start when the free CTA reaches the upload or matching journey. Separately count actual match submission.
3. Count a paid click when an enabled pack CTA opens checkout. Exclude disabled views from paid conversion denominators.
4. Count sign-in completion when checkout resumes with a verified session and the same pack. Use only sign-in-required attempts as the denominator.
5. Count a purchase once per server-confirmed successful live payment. Browser returns and wallet callbacks alone do not qualify.
6. Count a grant once per corresponding posted paid-credit ledger entry. Reconcile payments without grants, duplicates, refunds and billing-support contacts by locale.

Report starts and paid clicks per eligible view, confirmed purchases per paid checkout, grants per confirmed purchase, and refund or billing-support rates per purchase. Exclude owner tests, sandbox traffic, retries and repeat callbacks. Keep transaction references in restricted reconciliation systems. Keep CV text, job ads, personal identifiers and payment details out of analytics.

## Release gates

- Approve bilingual terms, refund text, effective dates and support handling. Confirm the SAR 29 final total, tax treatment and receipt. No VAT-inclusive assertion was added.
- Verify actual grant rules, daily job schedule, failure restoration and both timing cases above against the intended production policy.
- Confirm preview routing, crawler extraction, real OAuth redirects, seal destination, iOS Safari and Android Chrome with the deployed configuration. Check the signed-in card, wallet, bank challenge and cancellation screens.
- A read-only production configuration check on 7 December reported enabled, live, 100 credits and SAR 29. The previously documented Geidea preview returned HTTP 404. No provider checkout, webhook delivery, settlement, receipt or live refund was attempted. Require an identified sandbox for provider testing and separate owner authorization for any later production verification.
