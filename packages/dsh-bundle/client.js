/**
 * DSH Client half: one native right-sidebar tab hosting the copilot panel, plus
 * the bridge that lets the panel act on the conversation it sits in.
 *
 * The body is an iframe on `/poe/app`, which the Host half serves from the same
 * single-file UI build the Antigravity MCP App uses. Keeping the views in an
 * iframe means one React tree for both harnesses instead of a second port.
 *
 * Panel → conversation: the panel posts a message, this module resolves the
 * Session the tab belongs to (the sidebar marks it with
 * `data-sidebar-right-session`), and the Host queues it through
 * `agent.inbox.followup()` (a real turn) or `.inject()` (context only).
 */
window.__ModuleLoader__.load({
  id: '@local/poe-copilot-dsh',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const TAB_ID = '@local/poe-copilot-dsh/panel';
    const TAB_KIND = 'poe-copilot';

    /** Frame element of the mounted panel, used to find its Session owner. */
    let frame = null;

    function sidebarSessionId() {
      let element = frame;
      while (element) {
        const dataset = element.dataset;
        if (dataset && dataset.sidebarRightSession) return dataset.sidebarRightSession;
        element = element.parentElement;
      }
      return undefined;
    }

    function replyTo(source, origin, payload) {
      try {
        source?.postMessage({ ...payload, bridge: 'poe-copilot' }, origin);
      } catch {
        // The panel navigated away or the message channel closed.
      }
    }

    async function handleInject(requestId, text, mode) {
      const response = await fetch('/poe/api/inject', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: sidebarSessionId(), text, mode })
      });
      const body = await response.json().catch(() => null);
      if (body && body.ok) return { ok: true, mode: body.mode };
      return { ok: false, error: (body && body.error) || `HTTP ${response.status}` };
    }

    function CopilotPage() {
      return h('iframe', {
        ref: (element) => {
          frame = element;
        },
        src: '/poe/app',
        title: 'PoE Copilot',
        style: {
          display: 'block',
          width: '100%',
          height: '100%',
          border: '0',
          background: 'var(--dsw-alias-bg-base, #0b0e14)',
          colorScheme: 'normal'
        }
      });
    }

    return {
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        ctx.effect(() =>
          ctx.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            title: () => 'PoE Copilot',
            keepMounted: true,
            guide: [
              {
                id: 'poe-copilot',
                title: 'PoE Copilot',
                description: 'PoE1/PoE2 构筑诊断、待办、仓库布局、估价与 PoB 实算'
              }
            ]
          })
        );

        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, CopilotPage)
        );

        ctx.effect(() => {
          const onMessage = (event) => {
            if (event.origin !== window.location.origin) return;
            const data = event.data;
            if (!data || data.bridge !== 'poe-copilot' || data.type !== 'inject') return;
            const requestId = data.requestId;
            handleInject(requestId, String(data.text ?? ''), data.mode === 'context' ? 'context' : 'prompt')
              .then((result) => replyTo(event.source, event.origin, { type: 'inject-result', requestId, ...result }))
              .catch((error) =>
                replyTo(event.source, event.origin, {
                  type: 'inject-result',
                  requestId,
                  ok: false,
                  error: error instanceof Error ? error.message : String(error)
                })
              );
          };
          window.addEventListener('message', onMessage);
          return () => window.removeEventListener('message', onMessage);
        });
      }
    };
  }
});
