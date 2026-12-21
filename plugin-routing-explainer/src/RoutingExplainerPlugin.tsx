import * as React from 'react';
import * as Flex from '@twilio/flex-ui';
import { FlexPlugin } from '@twilio/flex-plugin';
import { Button } from '@twilio-paste/core/button';
import { CustomizationProvider } from '@twilio-paste/core/customization';
import { SearchIcon } from '@twilio-paste/icons/esm/SearchIcon';
import { canUseExplainer } from './access';
import { createApi } from './api';
import { selectTask } from './selection';
import { ExplainerView } from './views/ExplainerView';

const PLUGIN_NAME = 'RoutingExplainerPlugin';
export const VIEW_NAME = 'routing-explainer';

/** Re-renders when Flex's active view changes, so the side link can show its selected state. */
function useActiveView(manager: Flex.Manager): string {
  const read = () => manager.store.getState().flex.view.activeView as string;
  const [view, setView] = React.useState(read);
  React.useEffect(() => manager.store.subscribe(() => setView(read())), []);
  return view;
}

const open = () => void Flex.Actions.invokeAction('NavigateToView', { viewName: VIEW_NAME });

export default class RoutingExplainerPlugin extends FlexPlugin {
  constructor() {
    super(PLUGIN_NAME);
  }

  init(flex: typeof Flex, manager: Flex.Manager): void {
    if (!canUseExplainer(manager.user.roles)) return;

    // Without this, every Paste component we render crashes: Flex does not share its theme.
    // https://www.twilio.com/docs/flex/developer/ui/use-paste-with-a-plugin
    flex.setProviders({ PasteThemeProvider: CustomizationProvider });

    const api = createApi({
      baseUrl: process.env.FLEX_APP_SERVERLESS_URL ?? '',
      // Read on every request: the Flex token is refreshed periodically (SPEC 5.4).
      getToken: () => manager.store.getState().flex.session.ssoTokenPayload.token,
    });

    // 1. Side nav item and its view.
    const ExplainerSideLink: React.FC = () => (
      <flex.SideLink
        showLabel
        icon={<SearchIcon decorative />}
        iconActive={<SearchIcon decorative />}
        isActive={useActiveView(manager) === VIEW_NAME}
        onClick={open}
      >
        Routing Explainer
      </flex.SideLink>
    );
    flex.SideNav.Content.add(<ExplainerSideLink key="routing-explainer-link" />);
    flex.ViewCollection.Content.add(
      <flex.View name={VIEW_NAME} key="routing-explainer-view">
        <ExplainerView api={api} />
      </flex.View>,
    );

    // 2. "Why isn't this routing?" on a task: the agent task canvas and the Teams view task canvas.
    const ExplainButton: React.FC<{ task?: { taskSid?: string } }> = ({ task }) =>
      task?.taskSid ? (
        <Button
          variant="secondary"
          size="small"
          onClick={() => {
            selectTask(task.taskSid as string);
            open();
          }}
        >
          Why isn't this routing?
        </Button>
      ) : null;
    flex.TaskCanvasHeader.Content.add(<ExplainButton key="routing-explainer-task" />, {
      sortOrder: -1,
    });
    flex.Supervisor.TaskCanvasHeader.Content.add(
      <ExplainButton key="routing-explainer-team-task" />,
      {
        sortOrder: -1,
      },
    );
  }
}
