import { Handler } from '@netlify/functions';
import { createHash } from "crypto";
import { processMatchOnly } from "../lib/gemini-client.js";
import { checkFreePreviewRateLimit, releaseFreeAllowance, tryConsumeFreeAllowance, withRateLimit } from "../lib/rate-limiter.js";
import { MatchRequestSchema, formatZodError } from "../lib/resume-schemas.js";
import { initSentry, captureError, summarizeErrorForLog } from "../lib/sentry.js";
import { checkCredits, consumeCredits, isEmailVerified } from "../lib/credit-manager.js";
import { getClientIP } from "../lib/ip-utils.js";
import { getSupabaseClient } from "../lib/supabase-client.js";
import { normalizeScore } from "../lib/score-utils.js";
import { buildStrategicRealityCheckSummary } from "../lib/strategic-reality-check.js";
import { MODELS } from "../lib/model-registry.js";

initSentry();

const baseHandler: Handler = async (event) => {
  // Outer try-catch prevents ANY uncaught exception from escaping the handler
  // (uncaught exceptions cause Netlify to return 502 Bad Gateway)
  try {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }

  let rawBody: Record<string, unknown>;
  try {
    rawBody = JSON.parse(event.body || "{}");
  } catch {
    rawBody = {};
  }
  const freePreviewRequested = rawBody.freePreview === true;
  const refresh = rawBody.refreshRequestId;
  const refreshId = typeof refresh === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(refresh) ? refresh : null;
  if (refresh !== undefined && !refreshId) return { statusCode: 400, body: '{"error":"Invalid refresh request"}' };
  let refreshStage = 'preflight';
  const isVerifyMode = rawBody.mode === 'verify';
  // Only the user-initiated applied-subset re-check is eligible for the free
  // allowance below — the optional full-set verification also sends
  // mode:'verify' (same jobText) but must always bill normally, otherwise it
  // silently spends the user's one free check before they ever see it.
  const isAppliedSubsetVerify = !refreshId && isVerifyMode && rawBody.verifyKind === 'applied_subset';

  // Extract auth token from header
  const authHeader = event.headers.authorization || event.headers.Authorization;
  const client = getSupabaseClient();
  let user: any = null;
  let userEmail: string | undefined;

  if (!freePreviewRequested && !authHeader) {
    return {
      statusCode: 401,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "Authentication required. Please sign in." })
    };
  }

  if (authHeader) {
    if (!client) {
      return {
        statusCode: 503,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: "Service temporarily unavailable" })
      };
    }

    // Verify token and get authenticated user
    const token = authHeader.replace(/^Bearer\s+/i, '');
    const { data: { user: authUser }, error: authError } = await client.auth.getUser(token);

    if (authError || !authUser) {
      return {
        statusCode: 401,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: "Invalid or expired authentication token" })
      };
    }
    user = authUser;
    userEmail = authUser.email;
  }

  // Same rule as optimize/optimize-stream: `freePreview` is a claim by the client,
  // not an authorization. The client sent it for SIGNED-IN users whenever a
  // localStorage counter was under three, so the guest limiter answered paying
  // customers with 429 `guest/free-preview-used` and no credit was consumed
  // (Sentry JAVASCRIPT-REACT-1H). Honoured only for a caller we could not
  // authenticate at all.
  const freePreview = freePreviewRequested && !user;

  // An authenticated account with no email cannot be billed, so serving it free was
  // a bypass. Google OAuth is the only sign-in path and always yields an email.
  if (user && !userEmail) {
    return {
      statusCode: 403,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        error: "Your account has no email address on file, so credits cannot be applied. Please contact support.",
        code: "auth/no-email",
      }),
    };
  }

  // Extract IP and email verification for anti-abuse checks
  const ipAddress = getClientIP(event);
  const emailVerified = isEmailVerified(user);

  if (freePreview) {
    const previewLimit = await checkFreePreviewRateLimit(event, "ai-match-free-preview", user?.id || userEmail);
    if (!previewLimit.allowed && previewLimit.response) {
      return previewLimit.response;
    }
  }

  // First applied-subset re-score per (user, job description) is free; later
  // re-scores on the same job charge normally. `verifyKind` is client-supplied
  // like any other request field, so this is a bound on exposure (at most one
  // free ai_match per user+JD), not a spoof-proof gate — the Upstash one-shot
  // allowance is what actually limits the cost of someone hand-crafting the
  // request. Consumed BEFORE we know the AI call will succeed; if it doesn't,
  // `freeVerifyKey` below is used to give the allowance back rather than
  // burning it on a dud request.
  let grantedFreeVerify = false;
  let freeVerifyKey: string | null = null;
  if (isAppliedSubsetVerify && userEmail && user?.id && typeof rawBody.jobText === 'string') {
    // Normalized so a stray trailing space doesn't mint a fresh free grant.
    const normalizedJobText = rawBody.jobText.trim().replace(/\s+/g, ' ');
    const jdHash = createHash('sha256').update(normalizedJobText).digest('hex');
    freeVerifyKey = `${user.id}:${jdHash}`;
    grantedFreeVerify = await tryConsumeFreeAllowance('applied-verify-free', freeVerifyKey);
  }

  if (isAppliedSubsetVerify && rawBody.requireFreeVerify === true && !grantedFreeVerify && !freePreview) {
    return {
      statusCode: 409,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Free re-check unavailable. Confirm the credit cost to continue.', code: 'credits/free-check-unavailable' }),
    };
  }

  // Check credits BEFORE processing (2 credits for ai_match)
  const inputHash = refreshId ? createHash('sha256').update(JSON.stringify([rawBody.resumeText, rawBody.jobText, rawBody.language])).digest('hex') : null;
  let priorReceipt = null;
  if (refreshId && client && user) {
    const { data, error } = await client.from('assessment_refresh_receipts').select('input_hash,credits_remaining')
      .eq('owner_id', user.id).eq('request_id', refreshId).maybeSingle();
    if (error) {
      captureError(new Error('Refresh assessment preflight failed'), { function: 'ai-match', feature: 'refresh-assessment', operationId: refreshId, stage: refreshStage, code: 'RECEIPT_LOOKUP_FAILED' });
      return { statusCode: 503, body: '{"error":"Assessment temporarily unavailable"}' };
    }
    if (data && data.input_hash !== inputHash) return { statusCode: 409, body: '{"error":"Refresh inputs changed"}' };
    priorReceipt = data;
  }
  const creditCheck = freePreview || !userEmail || grantedFreeVerify || priorReceipt
    ? { hasCredits: true, required: 0, available: 0 }
    : await checkCredits(userEmail, 'ai_match', { ipAddress, emailVerified });

  if (!creditCheck.hasCredits) {
    return {
      statusCode: 403,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        error: "Insufficient credits",
        creditsRequired: creditCheck.required,
        creditsAvailable: creditCheck.available,
        creditsNeeded: creditCheck.required - creditCheck.available
      })
    };
  }

  try {
    // Validate request using Zod schema
    const parseResult = MatchRequestSchema.safeParse(rawBody);
    if (!parseResult.success) {
      const validationError = formatZodError(parseResult.error);
      console.error('[ai-match] Validation failed:', validationError);
      console.error('[ai-match] Received payload keys:', Object.keys(rawBody));
      if (grantedFreeVerify && freeVerifyKey) {
        await releaseFreeAllowance('applied-verify-free', freeVerifyKey);
      }
      return {
        statusCode: 400,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: validationError })
      };
    }

    const { resumeText, jobText, language, mode } = parseResult.data;
    if (mode === 'verify') {
      console.log(`[ai-match] verify mode requested; freeVerifyGranted=${grantedFreeVerify}`);
    }

    // Use fast match-only function for quick scoring (~10-15 seconds)
    const aiStartTime = Date.now();
    refreshStage = 'provider';
    const match = await processMatchOnly(resumeText, jobText, language);
    const latencyMs = Date.now() - aiStartTime;
    const normalizedScore = normalizeScore(match.score, 'match score');

    // Map to frontend expected format
    const response = {
      score: normalizedScore,
      // Deprecated compatibility aliases: these repeat the overall score and
      // must never be presented as independent coverage or similarity metrics.
      coverage: normalizedScore / 100,
      similarity: normalizedScore / 100,
      missingKeywords: match.missingKeywords,
      summary_bullets: match.summary_bullets || [],
      strongMatches: match.strongMatches,
      matched_keywords: match.strongMatches,
      recommendations: match.missingKeywords.slice(0, 5).map((k: string) =>
        language === 'ar' ? `أضف "${k}" إلى سيرتك الذاتية` : `Consider adding "${k}" to your resume`
      ),
      overallAssessment: match.reasoning,
      explanation: {
        reason: match.reasoning,
        tips: match.missingKeywords.map((k: string) =>
          language === 'ar' ? `أضف "${k}" إلى سيرتك الذاتية` : `Consider adding "${k}" to your resume`
        )
      },
      categoryScores: match.categoryScores || null,
      strategicRealityCheck: match.strategicRealityCheck || null,
      interviewPrep: null,
      gapAnalysis: [],
      keywordStrategy: null,
      debug: {
        model: MODELS.flash,
        latencyMs,
      },
    };

    // Consume credits AFTER successful match (BEFORE database writes to minimize latency)
    refreshStage = 'billing';
    let creditResult: { creditsRemaining: number | null };
    if (priorReceipt) creditResult = { creditsRemaining: priorReceipt.credits_remaining };
    else if (freePreview || !userEmail || grantedFreeVerify) creditResult = { creditsRemaining: null };
    else if (refreshId && client && user) {
      const { data, error } = await client.rpc('debit_assessment_refresh', {
        p_owner: user.id, p_request: refreshId, p_hash: inputHash, p_email: userEmail,
      });
      if (error || !Number.isInteger(data)) throw new Error('Assessment debit failed');
      creditResult = { creditsRemaining: data };
    } else creditResult = await consumeCredits(userEmail, 'ai_match');

    // Save privacy-safe summary metadata ASYNCHRONOUSLY (don't await - fire and forget)
    // This prevents database latency from eating into the 90s Netlify timeout.
    if (userEmail && user && client) {
      const realityCheckSummary = buildStrategicRealityCheckSummary({
        userId: user.id,
        matchScore: normalizedScore,
        language,
        resumeText,
        jobText,
        strategicRealityCheck: response.strategicRealityCheck,
      });

      if (realityCheckSummary) {
        Promise.resolve(
          client.from('strategic_reality_checks').insert(realityCheckSummary)
        ).catch((dbError: Error) => {
          console.warn('[ai-match] Reality Check summary insert failed:', summarizeErrorForLog(dbError));
        });
      } else {
        console.warn('[ai-match] Reality Check summary persistence skipped: missing hash secret or invalid summary');
      }
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...response,
        creditsRemaining: creditResult.creditsRemaining,
        freePreview,
        freeVerify: grantedFreeVerify,
      }),
    };

  } catch (error) {
    const errorDetails = error as any;
    console.error("Match error details:", summarizeErrorForLog(error));

    if (grantedFreeVerify && freeVerifyKey) {
      await releaseFreeAllowance('applied-verify-free', freeVerifyKey);
    }

    // Don't send timeout errors to Sentry (expected behavior under load)
    if (refreshId) {
      const code = errorDetails?.status === 504 || errorDetails?.name === 'TimeoutError' ? 'TIMEOUT'
        : refreshStage === 'billing' ? 'DEBIT_FAILED' : 'MATCH_FAILED';
      captureError(new Error(`Refresh assessment ${refreshStage}: ${code}`), {
        function: 'ai-match', feature: 'refresh-assessment', operationId: refreshId, stage: refreshStage, code,
      });
    } else if (errorDetails?.name !== 'TimeoutError') {
      let rawBody: Record<string, unknown> = {};
      try {
        rawBody = event.body ? JSON.parse(event.body) : {};
      } catch {
        rawBody = {};
      }
      captureError(error, {
        function: 'ai-match',
        payload: {
          resumeTextLength: typeof rawBody.resumeText === 'string' ? rawBody.resumeText.length : 0,
          jobTextLength: typeof rawBody.jobText === 'string' ? rawBody.jobText.length : 0,
          hasResumeText: Boolean(rawBody.resumeText),
          hasJobText: Boolean(rawBody.jobText),
          language: rawBody.language || null,
        },
      });
    }

    // Return 504 for timeout errors, 500 for other errors
    const isTimeout = errorDetails?.name === 'TimeoutError' || errorDetails?.status === 504;

    return {
      statusCode: isTimeout ? 504 : 500,
      headers: {
        "Content-Type": "application/json",
        ...(isTimeout && {
          'Retry-After': '30',
          'X-Timeout-Location': 'openrouter-api'
        })
      },
      body: JSON.stringify({
        error: isTimeout
          ? 'Analysis timed out due to high AI service load. This is automatically retried - please wait.'
          : "Failed to analyze match. Please try again.",
        retryable: isTimeout,
        troubleshooting: isTimeout
          ? 'The AI service (OpenRouter) is experiencing delays. Automatic retries are in progress.'
          : 'Check your network connection and authentication status. If the issue persists, contact support.'
      }),
    };
  }

  } catch (outerError) {
    // This catches ANY uncaught error (e.g., from checkCredits, getClientIP, getSupabaseClient)
    // Without this, the error escapes the handler and Netlify returns 502
    console.error('[ai-match] Uncaught handler error:', summarizeErrorForLog(outerError));
    captureError(outerError, { function: 'ai-match', phase: 'outer-catch' });
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        error: "An unexpected error occurred. Please try again.",
      }),
    };
  }
};

// Export handler with rate limiting applied
export const handler = withRateLimit("ai-match", baseHandler);
