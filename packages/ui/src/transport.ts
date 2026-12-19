import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from '@modelcontextprotocol/ext-apps';

/**
 * The one seam between the copilot views and the harness they run in.
 *
 * Everything above this file is host-agnostic React; everything below is
 * one harness's wire.  The Antigravity harness speaks the MCP App protocol
 * (`@modelcontextprotocol/ext-apps`, `aux_pane`); the DSH harness speaks HTTP
 * to its own bundle route.  Views never import a host SDK.
 */
export interface CopilotHostCapabilities {
  /** host lets the view call server tools directly */
  serverTools: boolean;
  /** host lets the view push a user message into the conversation */
  message: boolean;
  /** host lets the view attach context to the model prompt */
  updateModelContext: boolean;
}

/** Freshness of the shared data dir, for hosts where another harness can write it. */
export interface CopilotStamp {
  todos: number;
  annotations: number;
  pinned: number;
  goals: number;
  dossiers?: number;
  treeScans?: number;
}

export interface CopilotTransport {
  readonly kind: 'antigravity' | 'dsh' | 'standalone';
  connect(): Promise<CopilotHostCapabilities>;
  /** Raw tool result; protocol-level unwrapping stays in the view layer. */
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  sendMessage?(text: string): Promise<void>;
  updateModelContext?(text: string): Promise<void>;
  clearModelContext?(): Promise<void>;
  /** Optional: tells the view that another harness changed the shared state. */
  stamp?(): Promise<CopilotStamp>;
  /** Optional: cross-harness UI state (active panel, preferences). */
  loadUiState?(): Promise<{ ui?: Record<string, unknown> } | null>;
  saveUiState?(patch: Record<string, unknown>): Promise<void>;
  /** Open an external URL via host capability (required inside sandboxed MCP App iframes). */
  openLink?(url: string): Promise<boolean>;
  onToolInput(cb: () => void): void;
  onToolResult(cb: (raw: unknown) => void): void;
  onToolCancelled(cb: () => void): void;
}

function applyHostContext(ctx: McpUiHostContext | null | undefined): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

export function createAntigravityTransport(): CopilotTransport {
  const app = new App({ name: 'PoE Copilot', version: '0.1.0' }, {});

  let onInput: (() => void) | null = null;
  let onResult: ((raw: unknown) => void) | null = null;
  let onCancelled: (() => void) | null = null;

  // Handlers must be registered before connect() so no host notification is missed.
  app.ontoolinput = () => onInput?.();
  app.ontoolresult = (result) => onResult?.(result);
  app.ontoolcancelled = () => onCancelled?.();
  app.onhostcontextchanged = (ctx) => applyHostContext(ctx);

  const caps: CopilotHostCapabilities = {
    serverTools: false,
    message: false,
    updateModelContext: false
  };

  return {
    kind: 'antigravity',
    async connect() {
      await app.connect();
      const hostCaps = app.getHostCapabilities();
      caps.serverTools = Boolean(hostCaps?.serverTools);
      caps.message = Boolean(hostCaps?.message);
      caps.updateModelContext = Boolean(hostCaps?.updateModelContext);
      applyHostContext(app.getHostContext() ?? null);
      return caps;
    },
    callTool: (name, args) => app.callServerTool({ name, arguments: args }),
    async stamp() {
      const raw = (await app.callServerTool({
        name: 'app_state_stamp',
        arguments: {}
      })) as { structuredContent?: CopilotStamp } | null;
      return raw?.structuredContent ?? { todos: 0, annotations: 0, pinned: 0, goals: 0 };
    },
    async sendMessage(text) {
      await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
    },
    async updateModelContext(text) {
      await app.updateModelContext({ content: [{ type: 'text', text }] });
    },
    async clearModelContext() {
      await app.updateModelContext({ content: [] });
    },
    async loadUiState() {
      const raw = (await app.callServerTool({
        name: 'app_ui_state_get',
        arguments: {}
      })) as { structuredContent?: { ui?: Record<string, unknown> } } | null;
      return raw?.structuredContent ?? null;
    },
    async saveUiState(patch) {
      await app.callServerTool({
        name: 'app_ui_state_put',
        arguments: { patch, source: 'antigravity' }
      });
    },
    async openLink(url) {
      try {
        const res = await app.openLink({ url });
        return !res?.isError;
      } catch {
        return false;
      }
    },
    onToolInput(cb) {
      onInput = cb;
    },
    onToolResult(cb) {
      onResult = cb;
    },
    onToolCancelled(cb) {
      onCancelled = cb;
    }
  };
}

/**
 * DSH harness: the page is served by the bundle's own Host routes
 * (`GET /poe/app`), and tools execute through `POST /poe/api/call` against the
 * shared runtime. No host SDK, no postMessage bridge — except for the two
 * conversation directions, which ride a postMessage to the tab's client half.
 */
export function createDshTransport(): CopilotTransport {
  const apiBase =
    (globalThis as { __POE_COPILOT_API__?: string }).__POE_COPILOT_API__ ?? '/poe/api';

  /** Ask the tab client half to queue something into the conversation. */
  const injectIntoConversation = async (
    mode: 'prompt' | 'context',
    text: string
  ): Promise<void> => {
    const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const result = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        window.removeEventListener('message', onMessage);
        reject(new Error('宿主没有响应（面板可能不是从侧边栏打开的）'));
      }, 6000);
      const onMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const data = event.data as
          | { bridge?: string; type?: string; requestId?: string; ok?: boolean; error?: string }
          | null;
        if (!data || data.bridge !== 'poe-copilot') return;
        if (data.type !== 'inject-result' || data.requestId !== requestId) return;
        window.clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve(data);
      };
      window.addEventListener('message', onMessage);
      window.parent.postMessage(
        { bridge: 'poe-copilot', type: 'inject', requestId, text, mode },
        window.location.origin
      );
    });
    if (!result.ok) throw new Error(result.error || '注入失败');
  };

  return {
    kind: 'dsh',
    async connect() {
      // A plain HTTP page needs no handshake; capability probing is a fetch.
      const caps: CopilotHostCapabilities = {
        serverTools: true,
        message: true,
        updateModelContext: true
      };
      try {
        const res = await fetch(`${apiBase}/tools`, { headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (error) {
        throw new Error(
          `无法连接 DSH 宿主路由 ${apiBase}（${error instanceof Error ? error.message : String(error)}）`
        );
      }
      return caps;
    },
    async callTool(name, args) {
      const res = await fetch(`${apiBase}/call`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, args })
      });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        throw new Error(`工具 ${name} 返回了非 JSON 响应（HTTP ${res.status}）`);
      }
      if (!res.ok && parsed === null) {
        throw new Error(`工具 ${name} 失败：HTTP ${res.status}`);
      }
      return parsed;
    },
    async stamp() {
      const res = await fetch(`${apiBase}/stamp`, { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as CopilotStamp;
    },
    async sendMessage(text) {
      await injectIntoConversation('prompt', text);
    },
    async updateModelContext(text) {
      await injectIntoConversation('context', text);
    },
    async loadUiState() {
      const res = await fetch(`${apiBase}/ui-state`, { headers: { accept: 'application/json' } });
      if (!res.ok) return null;
      return (await res.json()) as { ui?: Record<string, unknown> };
    },
    async saveUiState(patch) {
      const res = await fetch(`${apiBase}/ui-state`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ patch })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    },
    async openLink(url) {
      return Boolean(window.open(url, '_blank', 'noopener,noreferrer'));
    },
    onToolInput() {
      // No host-driven tool lifecycle on a plain page.
    },
    onToolResult() {
      // Results arrive as tool-call responses, not host notifications.
    },
    onToolCancelled() {
      // Nothing to cancel: HTTP requests abort with the page.
    }
  };
}

/**
 * Standalone host: our own Node server (`packages/standalone`) serves the panel
 * and executes the same tool table over plain HTTP. Wire-compatible with the DSH
 * transport, but there is no conversation to bridge into, so the message/context
 * capabilities stay off until the chat loop lands.
 */
export function createStandaloneTransport(): CopilotTransport {
  const apiBase = (globalThis as { __POE_COPILOT_API__?: string }).__POE_COPILOT_API__ ?? '/api';

  return {
    kind: 'standalone',
    async connect() {
      try {
        const res = await fetch(`${apiBase}/tools`, { headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (error) {
        throw new Error(
          `无法连接 standalone 宿主 ${apiBase}（${error instanceof Error ? error.message : String(error)}）`
        );
      }
      return { serverTools: true, message: false, updateModelContext: false };
    },
    async callTool(name, args) {
      const res = await fetch(`${apiBase}/call`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, args })
      });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        throw new Error(`工具 ${name} 返回了非 JSON 响应（HTTP ${res.status}）`);
      }
      if (!res.ok && parsed === null) {
        throw new Error(`工具 ${name} 失败：HTTP ${res.status}`);
      }
      return parsed;
    },
    async stamp() {
      const res = await fetch(`${apiBase}/stamp`, { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as CopilotStamp;
    },
    async loadUiState() {
      const res = await fetch(`${apiBase}/ui-state`, { headers: { accept: 'application/json' } });
      if (!res.ok) return null;
      return (await res.json()) as { ui?: Record<string, unknown> };
    },
    async saveUiState(patch) {
      const res = await fetch(`${apiBase}/ui-state`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ patch })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    },
    async openLink(url) {
      return Boolean(window.open(url, '_blank', 'noopener,noreferrer'));
    },
    onToolInput() {
      // Plain HTTP page: tool results arrive as call responses.
    },
    onToolResult() {
      // Nothing to observe beyond the response itself.
    },
    onToolCancelled() {
      // Requests abort with the page.
    }
  };
}

/** Pick a transport for the page we were loaded into. */
export function createTransport(): CopilotTransport {
  const requested = (globalThis as { __POE_COPILOT_HOST__?: string }).__POE_COPILOT_HOST__;
  if (requested === 'standalone') return createStandaloneTransport();
  return requested === 'dsh' ? createDshTransport() : createAntigravityTransport();
}
