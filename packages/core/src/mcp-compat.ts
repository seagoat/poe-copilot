import type { McpExtractedResult, UpstreamErrorCode, UpstreamErrorDetail } from './types.js';

interface RawToolResultLike {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type?: string; text?: string }>;
}

function classifyError(message: string, structuredError?: Record<string, unknown>): UpstreamErrorDetail {
  const explicitCode = typeof structuredError?.code === 'string' ? structuredError.code : null;
  const lower = message.toLowerCase();

  let code: UpstreamErrorCode = 'UPSTREAM_ERROR';
  let retryable = false;
  let retryAfterMs: number | undefined;

  if (typeof structuredError?.retryAfterMs === 'number') {
    retryAfterMs = structuredError.retryAfterMs;
  }

  if (
    explicitCode === 'RATE_LIMITED' ||
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('rate-limit') ||
    lower.includes('限流')
  ) {
    code = 'RATE_LIMITED';
    retryable = true;
    if (retryAfterMs == null) {
      const m = message.match(/(\d+(?:\.\d+)?)\s*(?:ms|s|秒)/i);
      if (m) {
        const val = Number(m[1]);
        retryAfterMs = m[0].toLowerCase().includes('ms') ? Math.round(val) : Math.round(val * 1000);
      } else {
        retryAfterMs = 5000;
      }
    }
  } else if (
    explicitCode === 'AUTH_EXPIRED' ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('poesessid') ||
    lower.includes('session expired') ||
    lower.includes('unauthorized')
  ) {
    code = 'AUTH_EXPIRED';
    retryable = false;
  } else if (
    explicitCode === 'UNSUPPORTED_BY_GAME' ||
    lower.includes('does not expose stash') ||
    lower.includes('poe1 only') ||
    lower.includes('not supported')
  ) {
    code = 'UNSUPPORTED_BY_GAME';
    retryable = false;
  } else if (explicitCode === 'NOT_FOUND' || lower.includes('not found')) {
    code = 'NOT_FOUND';
    retryable = false;
  }

  return {
    code,
    message: typeof structuredError?.message === 'string' ? structuredError.message : message,
    retryable: typeof structuredError?.retryable === 'boolean' ? structuredError.retryable : retryable,
    retryAfterMs
  };
}

/**
 * ADR-04 dual-read compatibility adapter:
 * Prefer `result.structuredContent` when available; fall back to `JSON.parse(content[0].text)`.
 */
export function extractMcpPayload<T = Record<string, unknown>>(
  rawResult: RawToolResultLike | null | undefined
): McpExtractedResult<T> {
  if (!rawResult || typeof rawResult !== 'object') {
    return {
      ok: false,
      source: 'error',
      error: {
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Empty MCP tool result',
        retryable: true
      }
    };
  }

  const firstText = Array.isArray(rawResult.content)
    ? rawResult.content.find((block) => block && block.type === 'text' && typeof block.text === 'string')?.text ?? ''
    : '';

  if (rawResult.isError) {
    const structured =
      rawResult.structuredContent && typeof rawResult.structuredContent === 'object'
        ? (rawResult.structuredContent as Record<string, unknown>)
        : undefined;
    const structuredErr =
      structured?.error && typeof structured.error === 'object'
        ? (structured.error as Record<string, unknown>)
        : undefined;
    return {
      ok: false,
      source: 'error',
      error: classifyError(firstText || 'Upstream MCP tool returned an error', structuredErr)
    };
  }

  if (rawResult.structuredContent !== undefined && rawResult.structuredContent !== null) {
    const sc = rawResult.structuredContent as Record<string, unknown>;
    if (sc && typeof sc === 'object' && sc.ok === false && sc.error && typeof sc.error === 'object') {
      return {
        ok: false,
        source: 'error',
        error: classifyError(firstText || 'Upstream error', sc.error as Record<string, unknown>)
      };
    }
    return {
      ok: true,
      data: rawResult.structuredContent as T,
      source: 'structuredContent'
    };
  }

  if (firstText.trim().length > 0) {
    try {
      const parsed = JSON.parse(firstText) as T;
      return {
        ok: true,
        data: parsed,
        source: 'textJson'
      };
    } catch {
      return {
        ok: false,
        source: 'error',
        error: classifyError(`Failed to parse upstream JSON payload: ${firstText.slice(0, 200)}`)
      };
    }
  }

  return {
    ok: false,
    source: 'error',
    error: {
      code: 'UPSTREAM_ERROR',
      message: 'Upstream MCP tool returned neither structuredContent nor text content',
      retryable: false
    }
  };
}
