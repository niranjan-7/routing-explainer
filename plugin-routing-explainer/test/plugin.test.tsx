import { CustomizationProvider } from '@twilio-paste/core/customization';

jest.mock('@twilio/flex-ui', () => ({ Actions: { invokeAction: jest.fn() } }));
jest.mock('@twilio/flex-plugin', () => ({ FlexPlugin: class {} }));
// ESM-only package; Jest runs CommonJS.
jest.mock('@twilio-paste/icons/esm/SearchIcon', () => ({ SearchIcon: () => null }));

const startAlerts = jest.fn();
jest.mock('../src/alerts', () => ({
  ...jest.requireActual('../src/alerts'),
  startAlerts: (...a: unknown[]) => startAlerts(...a),
}));

import { Actions } from '@twilio/flex-ui';
import RoutingExplainerPlugin from '../src/RoutingExplainerPlugin';

function setup(roles: string[]) {
  const calls: string[] = [];
  const slot = (name: string) => ({ Content: { add: () => calls.push(name) } });
  const setProviders = jest.fn(() => calls.push('providers'));
  const notifications = {
    registerNotification: jest.fn(),
    showNotification: jest.fn(),
    dismissNotification: jest.fn(),
    dismissNotificationById: jest.fn(),
  };
  const flex = {
    Notifications: notifications,
    NotificationBar: { Action: 'button' },
    NotificationType: { warning: 'warning' },
    setProviders,
    SideLink: 'a',
    View: 'div',
    SideNav: slot('sideNav'),
    ViewCollection: slot('view'),
    TaskCanvasHeader: slot('taskCanvas'),
    Supervisor: { TaskCanvasHeader: slot('teamTaskCanvas') },
  };
  new RoutingExplainerPlugin().init(flex as never, { user: { roles } } as never);
  return { calls, setProviders, notifications };
}

describe('RoutingExplainerPlugin', () => {
  it('gives Flex the Paste theme before adding any UI (without it the view crashes)', () => {
    const { calls, setProviders } = setup(['admin']);
    expect(setProviders).toHaveBeenCalledWith({ PasteThemeProvider: CustomizationProvider });
    expect(calls).toEqual(['providers', 'sideNav', 'view', 'taskCanvas', 'teamTaskCanvas']);
  });

  it('shows an alert in Flex and the browser, and opens the task from it', () => {
    const { notifications: n } = setup(['supervisor']);
    const registered = n.registerNotification.mock.calls[0][0];
    const show = startAlerts.mock.calls[startAlerts.mock.calls.length - 1][1];
    const alert = { message: 'A task has waited 12m 00s in Billing.', sid: 'WT1' };
    show(alert);
    expect(n.dismissNotificationById).toHaveBeenCalledWith(registered.id);
    expect(n.showNotification).toHaveBeenCalledWith(registered.id, alert);
    expect(registered.options.browser.body).toBe(alert.message);
    const shown = { id: registered.id, context: alert };
    registered.actions[0].props.onClick({}, shown);
    expect(Actions.invokeAction).toHaveBeenCalledWith('NavigateToView', {
      viewName: 'routing-explainer',
    });
    expect(n.dismissNotification).toHaveBeenCalledWith(shown);
  });

  it('adds nothing for an agent', () => {
    startAlerts.mockClear();
    expect(setup(['agent']).calls).toEqual([]);
    expect(startAlerts).not.toHaveBeenCalled();
  });
});
