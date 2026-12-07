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

    /** Client-side self-check, readable from the Host at GET /poe/api/client-report. */
    function report(payload) {
      try {
        void fetch('/poe/api/client-report', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...payload, at: new Date().toISOString(), href: window.location.pathname })
        });
      } catch {
        // Reporting must never break the sidebar.
      }
    }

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

    /**
     * Thin strip above the panel: shows whether the CN login cookie (POESESSID)
     * is still good and links to the local page that writes it. The cookie itself
     * never enters this frame — the page posts it straight to the Host, which
     * rewrites pipeline session.txt.
     */
    function SessionBar() {
      const [state, setState] = React.useState({ label: '登录态检测中…', color: 'var(--dsw-alias-fg-muted, #8a8f98)' });
      React.useEffect(() => {
        let alive = true;
        const refresh = async () => {
          try {
            const res = await fetch('/poe/api/session', { cache: 'no-store' });
            const body = await res.json();
            if (!alive) return;
            if (body && body.expired) setState({ label: '登录态已过期', color: '#f87171' });
            else if (body && body.present) setState({ label: '登录态正常', color: '#4ade80' });
            else setState({ label: '未配置登录态', color: '#fbbf24' });
          } catch {
            if (alive) setState({ label: '登录态未知', color: '#8a8f98' });
          }
        };
        void refresh();
        const timer = setInterval(refresh, 30000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, []);
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '4px 10px',
            fontSize: '12px',
            borderBottom: '1px solid var(--dsw-alias-border-subtle, #262b35)',
            background: 'var(--dsw-alias-bg-surface, #171a21)',
            flex: '0 0 auto'
          }
        },
        h('span', {
          key: 'dot',
          style: { width: '8px', height: '8px', borderRadius: '999px', background: state.color, display: 'inline-block' }
        }),
        h('span', { key: 'label', style: { color: 'var(--dsw-alias-fg-muted, #8a8f98)' } }, state.label),
        h(
          'a',
          {
            key: 'fix',
            href: '/poe/session',
            target: '_blank',
            rel: 'noreferrer',
            style: { marginLeft: 'auto', color: '#6ea8fe', textDecoration: 'none' }
          },
          '修复 / 更新'
        )
      );
    }

    function CopilotPage() {
      const frameRef = React.useCallback((element) => {
        frame = element;
      }, []);
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
        h(SessionBar, { key: 'bar' }),
        h('iframe', {
          key: 'frame',
          ref: frameRef,
          src: '/poe/app',
          title: 'PoE Copilot',
          style: {
            display: 'block',
            width: '100%',
            flex: '1 1 auto',
            minHeight: 0,
            border: '0',
            background: 'var(--dsw-alias-bg-base, #0b0e14)',
            colorScheme: 'normal'
          }
        })
      );
    }

    return {
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        const registry = ctx.get?.('sidebarRightTabs');
        const slots = ctx.get?.('slots');
        report({
          phase: 'apply-start',
          hasSidebarRightTabs: Boolean(registry),
          hasRegister: typeof registry?.register === 'function',
          hasSlots: Boolean(slots)
        });

        try {
          ctx.effect(() =>
            ctx.sidebarRightTabs.register({
              id: TAB_ID,
              kind: TAB_KIND,
              title: () => 'PoE Copilot',
              keepMounted: true,
              // `SidebarRightGuideEntry` is `{ id, order, title: () => string,
              // description?: () => string, icon? }`. Both thunks and a numeric
              // order are required: GuideBody calls `entry.title()`, and a
              // missing order leaves the sort undefined. A plain string here
              // throws during render and blanks the whole guide pane.
              guide: [
                {
                  id: 'poe-copilot',
                  order: 100,
                  title: () => 'PoE Copilot',
                  description: () => 'PoE1/PoE2 构筑诊断、待办、仓库布局、估价与 PoB 实算'
                }
              ]
            })
          );
          report({ phase: 'tab-registered', tabId: TAB_ID, kind: TAB_KIND });
        } catch (error) {
          report({
            phase: 'tab-register-failed',
            error: error instanceof Error ? `${error.name}: ${error.message}` : String(error)
          });
        }

        try {
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, CopilotPage)
          );
          report({ phase: 'slot-registered', key: TAB_ID });
        } catch (error) {
          report({
            phase: 'slot-register-failed',
            error: error instanceof Error ? `${error.name}: ${error.message}` : String(error)
          });
        }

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
