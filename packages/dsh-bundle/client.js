/**
 * DSH Client half: one native right-sidebar tab hosting the copilot panel.
 *
 * The body is an iframe on `/poe/app`, which the Host half serves from the same
 * single-file UI build the Antigravity MCP App uses. Keeping the views in an
 * iframe means one React tree for both harnesses instead of a second port, and
 * the transport inside that page talks to `/poe/api/call`.
 */
window.__ModuleLoader__.load({
  id: '@local/poe-copilot-dsh',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const TAB_ID = '@local/poe-copilot-dsh/panel';
    const TAB_KIND = 'poe-copilot';

    function CopilotPage() {
      return h('iframe', {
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
      }
    };
  }
});
