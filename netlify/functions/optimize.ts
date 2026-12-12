import type { Handler, HandlerEvent } from '@netlify/functions';
import { createHash } from 'crypto';
import { optimizeResume } from "../lib/gemini-client.js";
import { checkFreePreviewRateLimit } from "../lib/rate-limiter.js";
import dispatchOptimization from './optimize-stream.js';
import { OptimizeRequestSchema, formatZodError } from "../lib/resume-schemas.js";
import { initSentry, captureError } from "../lib/sentry.js";
import { checkCredits, consumeCredits, isEmailVerified } from "../lib/credit-manager.js";
import { getSupabaseClient } from "../lib/supabase-client.js";
import { beginOptimizationDebit } from '../lib/optimization-jobs.js';
import { publicOptimizeCode } from '../lib/optimize-error-code.js';
import { getClientIP } from "../lib/ip-utils.js";
import { detectVulnerabilities } from "../lib/vulnerability-detector.js";
import { buildOptimizeCacheKey, getCached, setCached } from "../lib/redis-cache.js";
import { buildEvidenceBackedOptimizationCards, calculateScores, hasCurrentEvidenceCards } from "../lib/optimize-cards.js";
import { buildRequestEvidenceSources, evidenceInputOmissions, requestEvidenceResumeText } from "../lib/optimization-evidence.js";
import { MODELS } from "../lib/model-registry.js";

initSentry();

const OPTIMIZE_CACHE_TTL_SECONDS = 600;

async function attachLiveCredits<T extends Record<string, unknown>>(
  payload: T,
  userEmail: string | undefined,
  freePreview: boolean,
): Promise<T & { creditsRemaining: number | null }> {
  if (freePreview || !userEmail) return { ...payload, creditsRemaining: null };
  try {
    const check = await checkCredits(userEmail, 'optimize');
    return { ...payload, creditsRemaining: check.available };
  } catch {
    return { ...payload, creditsRemaining: null };
  }
}

export const runOptimization = async (event: HandlerEvent, deploy?: { context: string; id: string }) => {
  let billingStateUnknown = false;
  let stage = 'cache';
  let evidenceFailures: Record<string, number> | undefined;
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }

  let rawBody: Record<string, unknown>;
  try {
    rawBody = JSON.parse(event.body || "{}");
  } catch {
    return {
      statusCode: 400,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "Invalid JSON body" }),
    };
  }
  const freePreviewRequested = rawBody.freePreview === true;

  // Extract auth token from header
  const authHeader = event.headers.authorization || event.headers.Authorization;
  let user: any = null;
  let userEmail: string | undefined;

  if (!freePreviewRequested && !authHeader) {
    return {
      statusCode: 401,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        error: "Authentication required. Please sign in."
      })
    };
  }

  if (authHeader) {
    // Verify token and get authenticated user
    const token = authHeader.replace(/^Bearer\s+/i, '');
    const supabase = getSupabaseClient();

    if (!supabase) {
      return {
        statusCode: 500,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          error: "Server configuration error. Please contact support."
        })
      };
    }

    const { data: { user: authUser }, error: authError } = await supabase.auth.getUser(token);

    if (authError || !authUser) {
      return {
        statusCode: 401,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          error: "Invalid or expired authentication token"
        })
      };
    }
    user = authUser;
    userEmail = authUser.email;
  }

  // `freePreview` is a claim made by the client, not an authorization.
  //
  // The client sent it for SIGNED-IN users whenever a localStorage counter was
  // under three, so the guest limiter answered paying customers with 429
  // `guest/free-preview-used` ("You've used your free preview... Please sign in")
  // and no credit was ever consumed — Sentry JAVASCRIPT-REACT-1H, preview_mode
  // true on a signed-in session. The claim is honoured ONLY for a caller we could
  // not authenticate at all; an authenticated request always goes through billing.
  const freePreview = freePreviewRequested && !user;

  // An authenticated account with no email cannot be billed, so serving it for
  // free was a bypass rather than a kindness. Google OAuth is the only sign-in
  // path and always yields an email, so this branch means something is wrong.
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

  try {
    // Validate request using Zod schema
    const parseResult = OptimizeRequestSchema.safeParse(rawBody);
    if (!parseResult.success) {
      return {
        statusCode: 400,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: formatZodError(parseResult.error) })
      };
    }

    const { resumeText, jobText, workHistory, language, userClarifications, userHardStops } = parseResult.data;

    // Detect career vulnerabilities from structured work history
    const vulnerabilities = workHistory?.length
      ? detectVulnerabilities(workHistory)
      : [];

    if (vulnerabilities.length > 0) {
      console.log(`[optimize] Detected ${vulnerabilities.length} career vulnerabilities:`, vulnerabilities.map(v => v.type));
    }

    // -----------------------------------------------------------------------
    // P0 FIX: Redis cache check — bypass Gemini on identical payloads
    // -----------------------------------------------------------------------
    const cacheKey = buildOptimizeCacheKey({
      userScope: user?.id || userEmail || `free-preview:${ipAddress || 'unknown'}`,
      resumeText,
      jobText,
      language: language || 'en',
      vulnerabilities: vulnerabilities.map((v: { type: string }) => v.type),
      userClarifications: userClarifications || '',
      userHardStops: userHardStops || [],
    });

    const cachedResponse = await getCached<Record<string, unknown>>(cacheKey);
    if (hasCurrentEvidenceCards(cachedResponse)) {
      console.log('[optimize] Cache HIT — returning cached result, skipping Gemini call.');
      const responsePayload = await attachLiveCredits(cachedResponse, userEmail, freePreview);
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json', 'X-Cache': 'HIT' },
        body: JSON.stringify(responsePayload),
      };
    }
    if (cachedResponse) {
      console.warn('[optimize] Cache HIT had no renderable cards — regenerating.');
    }
    console.log('[optimize] Cache MISS — calling Gemini.');
    // -----------------------------------------------------------------------

    if (freePreview) {
      const previewLimit = await checkFreePreviewRateLimit(event, "optimize-free-preview", user?.id || userEmail);
      if (!previewLimit.allowed && previewLimit.response) {
        return previewLimit.response;
      }
    }

    // Check credits after cache lookup so already-paid retries can return.
    const creditCheck = freePreview || !userEmail
      ? { hasCredits: true, required: 0, available: 0 }
      : await checkCredits(userEmail, 'optimize', { ipAddress, emailVerified });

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

    // Add timeout logging
    const startTime = Date.now();
    const evidenceSources = buildRequestEvidenceSources(resumeText, userClarifications);

    // Use dedicated optimizeResume function for faster, focused optimization
    stage = 'provider';
    const optimization = await optimizeResume(
      requestEvidenceResumeText(evidenceSources),
      jobText,
      language,
      vulnerabilities,
      userClarifications,
      userHardStops,
      {
        userRef: user?.id || null,
        jdFingerprint: createHash('sha256').update(jobText).digest('hex').slice(0, 16),
        evidenceSources,
        operationId: event.headers['x-watheq-operation-id'],
        retryValidation: Boolean(event.headers['x-watheq-operation-id']),
      },
    );

    console.log(`[optimize] Gemini call took ${Date.now() - startTime}ms`);
    console.log('[optimize] AI response summary:', {
      hasGapAnalysis: !!optimization?.gap_analysis,
      gapAnalysisCount: optimization?.gap_analysis?.length || 0,
      hasCategoryScores: !!optimization?.category_scores,
      matchScore: optimization?.match_score,
      hasProjectImprovements: !!optimization?.project_improvements,
      projectImprovementsCount: optimization?.project_improvements?.length || 0,
      hasCertificationRecs: !!optimization?.certification_recommendations,
      certificationRecsCount: optimization?.certification_recommendations?.length || 0,
    });

    // CRITICAL: Handle cases where AI returns incomplete data
    if (!optimization) {
      console.error('[optimize] CRITICAL: optimization is undefined!');
      return {
        statusCode: 500,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          error: "AI optimization failed to generate suggestions. Please try with a shorter resume or job description.",
        })
      };
    }

    // Map to frontend expected format (Cards)
    stage = 'evidence';
    const { cards, diagnostics } = await buildEvidenceBackedOptimizationCards(optimization, { logPrefix: '[optimize]', sources: evidenceSources });
    evidenceFailures = {};
    for (const diagnostic of diagnostics) for (const reason of diagnostic.reasons ?? []) {
      evidenceFailures[reason] = (evidenceFailures[reason] ?? 0) + 1;
    }
    if (cards.length === 0) throw Object.assign(new Error('AI optimization produced no usable evidence-backed edits'), {
      status: 422, code: 'OPTIMIZE_NO_VERIFIED_EDITS',
    });

    // Log processing summary
    console.log('[optimize] Processing complete:', {
      cardsGenerated: cards.length,
      sections: [...new Set(cards.map(c => c.section))],
    });

    // Use AI-calculated match score, or calculate from category_scores as fallback
    stage = 'scoring';
    let scores: ReturnType<typeof calculateScores>;
    try {
      scores = calculateScores(optimization, { cards, logPrefix: '[optimize]' });
    } catch (error) {
      if (error instanceof Error && error.message === 'AI optimization failed to calculate match score') {
        console.error('[optimize] AI did not return match_score or category_scores');
      }
      throw error;
    }
    const { beforeScore, estimatedImprovement } = scores;

    const bulletImprovements = optimization?.bullet_improvements || [];
    const addKeywords = optimization?.missing_keywords || [];

    // Extract JD-matched keywords (keywords resume already has that match JD)
    const matchedKeywords = optimization?.keywords_to_keep || [];

    // Extract all keywords the JD is looking for (matched + missing)
    const jdKeywords = [
      ...matchedKeywords,
      ...addKeywords
    ].filter((k: string, i: number, arr: string[]) => arr.indexOf(k) === i); // dedupe

    // Consume credits AFTER successful optimization
    stage = 'billing';
    const operationId = event.headers['x-watheq-operation-id'];
    if (!freePreview && userEmail) {
      // A lost marker acknowledgement is also uncertain. Never proceed to debit in that case.
      billingStateUnknown = true;
      if (!await beginOptimizationDebit(cacheKey + ':job', operationId)) throw Object.assign(
        new Error('Optimization charge is already held or worker ownership expired.'),
        { code: 'OPTIMIZE_BILLING_RECONCILIATION', status: 503 });
    }
    const creditResult = freePreview || !userEmail
      ? { success: true, creditsRemaining: null }
      : await consumeCredits(userEmail, 'optimize', null, operationId);

    if (!freePreview && userEmail && creditResult.success === false) {
      billingStateUnknown = false;
      console.warn('[optimize] Credit consumption failed post-generation - balance raced to insufficient');
      return {
        statusCode: 403,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          error: "Insufficient credits",
          code: 'OPTIMIZE_DEBIT_DECLINED', billingStateUnknown: false,
          creditsRequired: creditCheck.required,
          creditsAvailable: creditResult.creditsRemaining ?? 0,
          creditsNeeded: Math.max(0, creditCheck.required - (creditResult.creditsRemaining ?? 0))
        })
      };
    }

    stage = 'delivery';
    const responsePayload = {
      evidenceVersion: 2,
      cards: cards,
      evidenceSources,
      evidenceInputOmissions: evidenceInputOmissions(resumeText, userClarifications || '', evidenceSources),
      evidenceDiagnostics: diagnostics,
      keywords: {
        add: addKeywords,
        neutral: optimization?.keywords_to_keep || [],
        remove: optimization?.keywords_to_avoid || []
      },
      // Match scoring for Results Summary
      matchScoring: {
        beforeScore: Math.round(beforeScore),
        estimatedImprovement,
        jdKeywords: jdKeywords.slice(0, 20), // Cap at 20 for UI
        matchedKeywords: matchedKeywords.slice(0, 15),
        reasoning: null,
      },
      // Credit information
      creditsRemaining: creditResult.creditsRemaining,
      freePreview,
      // Gap Analysis - from AI response
      gapAnalysis: (optimization?.gap_analysis || []).map((gap: any) => ({
        requirement: gap.requirement || '',
        currentState: gap.current_state || '',
        severity: gap.gap_severity || 'minor',
        recommendation: gap.recommendation || ''
      })),
      // Keyword Strategy - simplified (not returned by optimizeResume)
      keywordStrategy: {
        mirroredPhrases: [],
        structuralChanges: [],
        hiddenMatches: []
      },
      // Category Scores
      categoryScores: optimization?.category_scores || null,
      // Position name suggestion from AI (only shown if is_necessary=true)
      positionSuggestion: optimization?.position_name_suggestion
        ? {
            ...optimization.position_name_suggestion,
            positionChanges: (optimization.position_name_suggestion.position_changes || []).map(
              (c: { original: string; suggested: string; change_needed: boolean }) => ({
                original: c.original,
                suggested: c.suggested,
                change_needed: c.change_needed,
              })
            ),
          }
        : null,
      // Project improvements from AI
      projectImprovements: (optimization?.project_improvements || []).map((proj: any) => ({
        project_name: proj.project_name || '',
        original: proj.original || '',
        improved: proj.improved || '',
        issue: proj.issue || '',
        rationale: proj.rationale || ''
      })),
      // Certification recommendations from AI (display-only)
      certificationRecommendations: (optimization?.certification_recommendations || []).map((cert: any) => ({
        name: cert.name || '',
        issuer: cert.issuer || '',
        relevance: cert.relevance || ''
      })),
      // Score Breakdown - simplified
      scoreBreakdown: null,
      source: "gemini",
      debug: {
        totalCards: cards.length,
        hasOptimization: !!optimization,
        hadBulletImprovements: bulletImprovements?.length > 0,
        hasJobDescription: Boolean(jobText && jobText.trim().length > 0),
        model: MODELS.flash,
        latencyMs: Date.now() - startTime,
      }
    };

    // -----------------------------------------------------------------------
    // Store result briefly because optimization cards can include resume snippets.
    // We cache AFTER credit consumption so replays are still free for the user
    // but don't re-charge — credits are only charged once per unique payload.
    // -----------------------------------------------------------------------
    const { creditsRemaining: _omittedCreditsRemaining, ...cacheablePayload } = responsePayload;
    void _omittedCreditsRemaining;
    await setCached(cacheKey, cacheablePayload, OPTIMIZE_CACHE_TTL_SECONDS);
    console.log('[optimize] Cache SET for key:', cacheKey.substring(0, 50));

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'X-Cache': 'MISS' },
      body: JSON.stringify(responsePayload),
    };

  } catch (error) {
    const errorDetails = error as { name?: string; status?: number; code?: string; retryable?: boolean } | null;

    // Preserve actionable pre-charge failures and keep unexpected errors generic.
    const isTimeout = errorDetails?.name === 'TimeoutError' || errorDetails?.status === 504;
    const status = isTimeout ? 504 : (errorDetails?.status === 422 || errorDetails?.status === 502 || errorDetails?.status === 503) ? errorDetails.status : 500;
    const code = publicOptimizeCode(errorDetails?.code, isTimeout);
    const diagnostic = { function: 'optimize', stage, status, code, evidenceFailures, validationCodes: (error as { validationCodes?: string[] })?.validationCodes,
      operationId: event.headers['x-watheq-operation-id'], deployContext: deploy?.context, deployId: deploy?.id,
      recovery: billingStateUnknown ? 'reconciliation' : 'before-charge' };
    console.error('[optimize] Operation failed', diagnostic);
    captureError(new Error('Optimization failed'), diagnostic);

    return {
      statusCode: status,
      headers: {
        'Content-Type': 'application/json',
        ...(isTimeout && {
          'Retry-After': '30',
          'X-Timeout-Location': 'openrouter-api'
        })
      },
      body: JSON.stringify({
        error: isTimeout
          ? 'Optimization timed out. Your answers are saved; please retry.'
          : code === 'OPTIMIZE_NO_VERIFIED_EDITS'
            ? 'No source-verified edits could be generated. No credits were charged. Review your resume and try again.'
            : 'Failed to optimize resume',
        code,
        retryable: isTimeout || errorDetails?.retryable === true,
        billingStateUnknown,
        reported: true,
      }),
    };
  }
};

// Legacy callers share the same durable job ownership as the modern endpoint.
export const handler: Handler = async (event) => {
  const origin = event.rawUrl || process.env.DEPLOY_URL || process.env.URL || 'https://watheqai.app';
  const response = await dispatchOptimization(new Request(new URL('/api/optimize-stream', origin), {
    method: event.httpMethod,
    headers: Object.fromEntries(Object.entries(event.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    ...(event.httpMethod === 'POST' ? { body: event.isBase64Encoded ? Buffer.from(event.body || '', 'base64') : event.body || '{}' } : {}),
  }));
  return { statusCode: response.status, headers: Object.fromEntries(response.headers), body: await response.text() };
};
