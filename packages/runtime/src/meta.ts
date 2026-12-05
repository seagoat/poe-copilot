// Shared shapes between the MCP transport and any other host (DSH bundle).
import { UpstreamToolError } from './upstream.js';

export const APP_URI = 'ui://poe-copilot/app.html';
export const APP_MIME = 'text/html;profile=mcp-app';

export const RESOURCE_META = {
  ui: {
    prefersBorder: false,
    csp: {
      resourceDomains: ['https://poecdn.game.qq.com', 'https://web.poecdn.com']
    }
  }
};

export const PANE_META = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'PoE Copilot' },
      { type: 'global', title: 'PoE Copilot' }
    ]
  }
};

export const INLINE_META = {
  ui: { resourceUri: APP_URI }
};

export const APP_ONLY_META = {
  ui: { visibility: ['app'] }
};

export function okResult(summaryText: string, structured: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: summaryText }],
    structuredContent: structured
  };
}

export function errResult(error: unknown) {
  if (error instanceof UpstreamToolError) {
    return {
      isError: true,
      content: [{ type: 'text' as const, text: `[${error.detail.code}] ${error.detail.message}` }],
      structuredContent: { ok: false, error: error.detail }
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
    structuredContent: {
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message, retryable: false }
    }
  };
}
