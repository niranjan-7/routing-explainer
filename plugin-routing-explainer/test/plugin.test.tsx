import { CustomizationProvider } from '@twilio-paste/core/customization';

jest.mock('@twilio/flex-ui', () => ({ Actions: { invokeAction: jest.fn() } }));
jest.mock('@twilio/flex-plugin', () => ({ FlexPlugin: class {} }));
// ESM-only package; Jest runs CommonJS.
jest.mock('@twilio-paste/icons/esm/SearchIcon', () => ({ SearchIcon: () => null }));

import RoutingExplainerPlugin from '../src/RoutingExplainerPlugin';

function setup(roles: string[]) {
  const calls: string[] = [];
  const slot = (name: string) => ({ Content: { add: () => calls.push(name) } });
  const setProviders = jest.fn(() => calls.push('providers'));
  const flex = {
    setProviders,
    SideLink: 'a',
    View: 'div',
    SideNav: slot('sideNav'),
    ViewCollection: slot('view'),
    TaskCanvasHeader: slot('taskCanvas'),
    Supervisor: { TaskCanvasHeader: slot('teamTaskCanvas') },
  };
  new RoutingExplainerPlugin().init(flex as never, { user: { roles } } as never);
  return { calls, setProviders };
}

describe('RoutingExplainerPlugin', () => {
  it('gives Flex the Paste theme before adding any UI (without it the view crashes)', () => {
    const { calls, setProviders } = setup(['admin']);
    expect(setProviders).toHaveBeenCalledWith({ PasteThemeProvider: CustomizationProvider });
    expect(calls).toEqual(['providers', 'sideNav', 'view', 'taskCanvas', 'teamTaskCanvas']);
  });

  it('adds nothing for an agent', () => {
    expect(setup(['agent']).calls).toEqual([]);
  });
});
