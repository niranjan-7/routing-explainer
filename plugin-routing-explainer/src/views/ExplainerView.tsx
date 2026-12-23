import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Heading } from '@twilio-paste/core/heading';
import { Input } from '@twilio-paste/core/input';
import { Label } from '@twilio-paste/core/label';
import { Separator } from '@twilio-paste/core/separator';
import { Spinner } from '@twilio-paste/core/spinner';
import { Tab, TabList, TabPanel, TabPanels, Tabs, useTabState } from '@twilio-paste/core/tabs';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import { DownloadReport } from '../components/DownloadReport';
import { FilterTrace } from '../components/FilterTrace';
import { FinishedTasks } from '../components/FinishedTasks';
import { History } from '../components/History';
import { Overview } from '../components/Overview';
import { PendingTasks } from '../components/PendingTasks';
import { TargetTrace } from '../components/TargetTrace';
import { Timeline } from '../components/Timeline';
import { TaskSummary } from '../components/TaskSummary';
import { SkillGaps } from '../components/SkillGaps';
import { TryWorkflow } from '../components/TryWorkflow';
import { VerdictBanner } from '../components/VerdictBanner';
import { VerifyPanel } from '../components/VerifyPanel';
import { WhatIfPanel } from '../components/WhatIfPanel';
import { WorkerMatrix } from '../components/WorkerMatrix';
import { WorkflowHealth } from '../components/WorkflowHealth';
import { WorkflowMap } from '../components/WorkflowMap';
import { useSelection } from '../selection';
import type { HistoryResponse, RoutingReport } from '../types';

type State =
  | { kind: 'idle' }
  | { kind: 'loading'; sid: string }
  | { kind: 'error'; sid: string; message: string }
  | { kind: 'done'; report: RoutingReport }
  | { kind: 'history'; history: HistoryResponse };

const WAITING = ['pending', 'reserved'];

const EXPLAIN_TAB = 'routing-explainer-explain';
const OVERVIEW_TAB = 'routing-explainer-overview';
const FINISHED_TAB = 'routing-explainer-finished';
const HEALTH_TAB = 'routing-explainer-health';
const MAP_TAB = 'routing-explainer-map';
const GAPS_TAB = 'routing-explainer-gaps';
const TRY_TAB = 'routing-explainer-try';
const SID = /^WT[0-9a-fA-F]{32}$/;

/** "Why isn't this task routing?": pick a task, read the answer. */
export const ExplainerView: React.FC<{ api: Api }> = ({ api }) => {
  const [input, setInput] = React.useState('');
  const [state, setState] = React.useState<State>({ kind: 'idle' });
  const [inputError, setInputError] = React.useState<string | null>(null);
  const request = React.useRef(0);
  const selected = useSelection();
  const tabs = useTabState({ baseId: 'routing-explainer', selectedId: EXPLAIN_TAB });
  const selectTab = tabs.select;

  const explain = React.useCallback(
    async (rawSid: string) => {
      const sid = rawSid.trim();
      if (!SID.test(sid)) {
        setInputError('A task SID starts with WT and is 34 characters long, for example WT0123…');
        return;
      }
      setInputError(null);
      setInput(sid);
      const id = ++request.current;
      setState({ kind: 'loading', sid });
      try {
        let report: RoutingReport | null = null;
        try {
          report = await api.report(sid);
        } catch (e) {
          // TaskRouter deletes finished tasks, but keeps their events.
          if (!(e instanceof ApiError && e.code === 'task_not_found')) throw e;
        }
        if (id !== request.current) return;
        if (report && WAITING.includes(report.task.assignmentStatus)) {
          setState({ kind: 'done', report });
          return;
        }
        const history = await api.history(sid);
        if (id === request.current) setState({ kind: 'history', history });
      } catch (e) {
        if (id === request.current) {
          setState({
            kind: 'error',
            sid,
            message: e instanceof ApiError ? e.message : 'Something went wrong. Try again.',
          });
        }
      }
    },
    [api],
  );

  // Another part of Flex (a task canvas button, an alert) asked to open something.
  React.useEffect(() => {
    if (!selected) return;
    if (selected.sid === null) {
      selectTab(OVERVIEW_TAB);
      return;
    }
    selectTab(EXPLAIN_TAB);
    void explain(selected.sid);
  }, [selected, explain, selectTab]);

  const currentSid =
    state.kind === 'done'
      ? state.report.task.sid
      : state.kind === 'history'
        ? state.history.task.sid
        : state.kind === 'idle'
          ? null
          : state.sid;

  return (
    <Box width="100%" height="100%" overflowY="auto">
      <Box padding="space70" style={{ maxWidth: 1400 }}>
        <Heading as="h2" variant="heading30">
          Routing Explainer
        </Heading>
        <Tabs state={tabs}>
          <TabList aria-label="Routing Explainer">
            <Tab id={EXPLAIN_TAB}>Explain a task</Tab>
            <Tab id={OVERVIEW_TAB}>Stuck tasks</Tab>
            <Tab id={FINISHED_TAB}>Finished tasks</Tab>
            <Tab id={MAP_TAB}>Workflow map</Tab>
            <Tab id={HEALTH_TAB}>Workflow health</Tab>
            <Tab id={GAPS_TAB}>Skill gaps</Tab>
            <Tab id={TRY_TAB}>Try a change</Tab>
          </TabList>
          <TabPanels>
            <TabPanel tabId={EXPLAIN_TAB}>
              <Text as="p">
                Why isn't this task routing? Pick a waiting task, or paste the SID of any task from
                the last 30 days.
              </Text>

              <Box
                as="form"
                display="flex"
                alignItems="flex-end"
                columnGap="space40"
                marginBottom="space50"
                onSubmit={(e: React.FormEvent) => {
                  e.preventDefault();
                  void explain(input);
                }}
              >
                <Box flexGrow={1}>
                  <Label htmlFor="task-sid">Task SID</Label>
                  <Input
                    id="task-sid"
                    type="text"
                    value={input}
                    placeholder="WT…"
                    onChange={(e) => setInput(e.target.value)}
                    hasError={inputError !== null}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Box>
                <Button
                  variant="primary"
                  type="submit"
                  disabled={input.trim() === '' || state.kind === 'loading'}
                >
                  Explain
                </Button>
              </Box>
              {inputError && (
                <Box marginBottom="space40">
                  <Alert variant="error">
                    <Text as="p">{inputError}</Text>
                  </Alert>
                </Box>
              )}

              <PendingTasks
                api={api}
                selectedSid={currentSid}
                onExplain={(sid) => void explain(sid)}
              />
              <Separator orientation="horizontal" verticalSpacing="space70" />

              {state.kind === 'idle' && (
                <Text as="p" data-testid="empty-state">
                  Nothing selected yet. Choose a waiting task above to see why it is stuck.
                </Text>
              )}
              {state.kind === 'loading' && (
                <Box display="flex" columnGap="space30" alignItems="center" data-testid="loading">
                  <Spinner decorative={false} title="Working out the routing" />
                  <Text as="span">Reading task {state.sid} and the workers…</Text>
                </Box>
              )}
              {state.kind === 'error' && (
                <Alert variant="error">
                  <Text as="p" fontWeight="fontWeightSemibold">
                    Could not explain {state.sid}
                  </Text>
                  <Text as="p">{state.message}</Text>
                  <Button variant="secondary" size="small" onClick={() => void explain(state.sid)}>
                    Try again
                  </Button>
                </Alert>
              )}
              {state.kind === 'history' && (
                <Box display="flex" flexDirection="column" rowGap="space70">
                  <DownloadReport of={{ kind: 'history', data: state.history }} />
                  <History history={state.history} />
                  <Timeline api={api} taskSid={state.history.task.sid} />
                </Box>
              )}
              {state.kind === 'done' && (
                <Box display="flex" flexDirection="column" rowGap="space70" data-testid="report">
                  <VerdictBanner report={state.report} />
                  <DownloadReport of={{ kind: 'report', data: state.report }} />
                  <TaskSummary report={state.report} />
                  <FilterTrace entries={state.report.filterTrace} />
                  <TargetTrace targets={state.report.targetTrace} queues={state.report.queues} />
                  <WorkerMatrix
                    workers={state.report.workers}
                    targets={state.report.targetTrace}
                    focusTarget={state.report.currentTargetIndex}
                  />
                  <WhatIfPanel
                    key={`${state.report.task.sid} ${state.report.generatedAt}`}
                    api={api}
                    report={state.report}
                  />
                  <Timeline api={api} taskSid={state.report.task.sid} />
                  <VerifyPanel api={api} taskSid={state.report.task.sid} />
                </Box>
              )}
            </TabPanel>
            <TabPanel tabId={OVERVIEW_TAB}>
              <Overview
                key={selected?.sid === null ? selected.nonce : 0} // an alert wants fresh data
                api={api}
                active={tabs.selectedId === OVERVIEW_TAB}
                onExplain={(sid) => {
                  selectTab(EXPLAIN_TAB);
                  void explain(sid);
                }}
              />
            </TabPanel>
            <TabPanel tabId={FINISHED_TAB}>
              <FinishedTasks
                api={api}
                active={tabs.selectedId === FINISHED_TAB}
                onExplain={(sid) => {
                  selectTab(EXPLAIN_TAB);
                  void explain(sid);
                }}
              />
            </TabPanel>
            <TabPanel tabId={MAP_TAB}>
              <WorkflowMap api={api} active={tabs.selectedId === MAP_TAB} />
            </TabPanel>
            <TabPanel tabId={HEALTH_TAB}>
              <WorkflowHealth api={api} active={tabs.selectedId === HEALTH_TAB} />
            </TabPanel>
            <TabPanel tabId={GAPS_TAB}>
              <SkillGaps
                api={api}
                active={tabs.selectedId === GAPS_TAB}
                onExplain={(sid) => {
                  selectTab(EXPLAIN_TAB);
                  void explain(sid);
                }}
              />
            </TabPanel>
            <TabPanel tabId={TRY_TAB}>
              <TryWorkflow
                api={api}
                active={tabs.selectedId === TRY_TAB}
                onExplain={(sid) => {
                  selectTab(EXPLAIN_TAB);
                  void explain(sid);
                }}
              />
            </TabPanel>
          </TabPanels>
        </Tabs>
      </Box>
    </Box>
  );
};
