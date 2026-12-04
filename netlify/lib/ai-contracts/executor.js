import { callOpenRouter } from '../openrouter-client.js';
import { summarizeErrorForLog } from '../sentry.js';
import { getAiContract } from './contracts/index.js';
import { AiContractError, toAiContractError } from './errors.js';
import { parseAiJson } from './json.js';
import { emptyRagContextProvider } from './rag-context.js';

async function resolveRetrievedContext(contractId, input, options) {
  const provider = options.contextProvider || emptyRagContextProvider;
  if (!provider || typeof provider.getContext !== 'function') {
    return { documents: [], citations: [] };
  }
  return provider.getContext({ contractId, input });
}

function buildCallOptions(contract, options) {
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.min(contract.timeoutMs, options.timeoutMs)
    : contract.timeoutMs;

  return {
    temperature: contract.temperature,
    maxTokens: contract.maxTokens,
    timeoutMs,
    reasoningBudget: contract.reasoningBudget,
    schemaName: contract.schemaName,
    featureName: options.featureName || contract.featureName,
    responseFormat: contract.responseFormat,
    modelId: options.modelId || contract.modelId,
    disableFallback: contract.disableFallback === true || options.disableFallback === true,
    includeResponseMetadata: options.includeResponseMetadata === true,
    userRef: options.userRef,
    // Telemetry options map to user_ref / jd_fingerprint at the logger boundary.
    jdFingerprint: options.jdFingerprint,
  };
}

export async function executeAiContract(contractId, input, options = {}) {
  const contract = getAiContract(contractId);
  const retrievedContext = await resolveRetrievedContext(contractId, input, options);
  const messages = contract.buildMessages(input, {
    ...options,
    retrievedContext,
  });
  const callOptions = buildCallOptions(contract, options);

  const optimize = contractId === 'optimize' || contractId === 'optimize_stream';
  const start = Date.now();
  const requestOptions = optimize ? { ...callOptions, requireSchemaSupport: true } : callOptions;
  const operationId = typeof options.operationId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(options.operationId)
    ? options.operationId : undefined;
  const execute = async (requestMessages, timeoutMs, attempt) => {
    let response;
    try {
      response = await callOpenRouter(contract.modelType, requestMessages, contract.jsonSchema, { ...requestOptions, timeoutMs });
    } catch (error) {
      if (!optimize || error?.name === 'TimeoutError' || error?.status === 504) throw error;
      const code = error?.code === 'AI_RESPONSE_TRUNCATED' ? error.code : 'AI_PROVIDER_ERROR';
      console.warn('[Optimize] Provider failed', { operationId, attempt, code, status: Number.isInteger(error?.status) ? error.status : undefined });
      throw new AiContractError('Optimize provider did not return a usable response.', { contractId, code, status: 502 });
    }
    const text = typeof response === 'string' ? response : response?.text;
    const parsed = parseAiJson(text, contractId);
    const validation = contract.outputSchema.safeParse(parsed);
    if (!validation.success) {
      console.warn(`[AI Contract:${contractId}] Output validation failed:`, {
        ...(optimize && { operationId, attempt }),
        issues: validation.error.issues.map(issue => ({
          field: Object.hasOwn(contract.jsonSchema.properties ?? {}, issue.path[0]) ? issue.path[0] : 'root',
          code: issue.code,
        })),
      });
      throw new AiContractError('AI response did not match the expected contract.', {
        contractId,
        code: 'AI_CONTRACT_VALIDATION_FAILED',
        status: 502,
        retryable: true,
        cause: validation.error,
        validationCodes: [...new Set(validation.error.issues.map(issue => issue.code))],
      });
    }
    if (optimize) console.info('[Optimize] Provider output validated', { operationId, attempt });
    const data = contract.transform
      ? contract.transform(validation.data, input, options)
      : validation.data;
    return options.includeResponseMetadata === true
      ? {
        data,
        metadata: typeof response === 'object' ? response.metadata ?? null : null,
      }
      : data;
  };
  try {
    try {
      return await execute(messages, callOptions.timeoutMs, 1);
    } catch (error) {
      const remaining = callOptions.timeoutMs - (Date.now() - start);
      const invalidOutput = error.validationCodes || ['AI_CONTRACT_JSON_PARSE_FAILED', 'AI_CONTRACT_NON_TEXT_RESPONSE'].includes(error.code);
      if (!optimize || options.retryValidation === false || !invalidOutput || remaining < 10000) throw error;
      console.info('[Optimize] Correcting provider output', { operationId, attempt: 1, code: error.code });
      return await execute([...messages, {
        role: 'user',
        content: 'Return a complete JSON object conforming to the response schema. Check required fields and value types. Keep every edit grounded in the supplied evidence. Omit unsupported edits.',
      }], remaining, 2);
    }
  } catch (error) {
    if (error instanceof AiContractError) throw error;
    if (error?.name === 'TimeoutError' || error?.status === 504) throw error;

    console.error(`[AI Contract:${contractId}] Execution failed:`, summarizeErrorForLog(error));
    throw toAiContractError(error, contractId);
  }
}

export { getAiContract };
