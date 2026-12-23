import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Badge } from '@twilio-paste/core/badge';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Label } from '@twilio-paste/core/label';
import { Option, Select } from '@twilio-paste/core/select';
import { Spinner } from '@twilio-paste/core/spinner';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import { formatDuration } from '../format';
import type { MapFilter, MapStep, WorkflowMapResponse, WorkflowsResponse } from '../types';
import { Code } from './Code';

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; map: WorkflowMapResponse };

/** A workflow drawn as one row per filter. Loads the first time its tab is opened. */
export const WorkflowMap: React.FC<{ api: Api; active: boolean }> = ({ api, active }) => {
  const [workflows, setWorkflows] = React.useState<WorkflowsResponse['workflows']>([]);
  const [sid, setSid] = React.useState('');
  const [state, setState] = React.useState<State>({ kind: 'idle' });
  const request = React.useRef(0);

  /** Without a SID: reads the list first and draws the first workflow. */
  const load = React.useCallback(
    async (wanted: string) => {
      const id = ++request.current;
      setState({ kind: 'loading' });
      try {
        let next = wanted;
        if (!next) {
          const list = (await api.workflows()).workflows;
          if (id !== request.current) return;
          setWorkflows(list);
          next = list[0]?.sid ?? '';
          setSid(next);
          if (!next) {
            setState({ kind: 'error', message: 'This workspace has no workflows.' });
            return;
          }
        }
        const map = await api.map(next);
        if (id === request.current) setState({ kind: 'done', map });
      } catch (e) {
        if (id === request.current)
          setState({
            kind: 'error',
            message: e instanceof ApiError ? e.message : 'Could not draw the workflow.',
          });
      }
    },
    [api],
  );

  React.useEffect(() => {
    if (active && state.kind === 'idle') void load('');
  }, [active, state.kind, load]);

  return (
    <Box display="flex" flexDirection="column" rowGap="space60">
      <Text as="p">How tasks move through a workflow, and where they are waiting now.</Text>
      <Box display="flex" alignItems="flex-end" columnGap="space40">
        {workflows.length > 0 && (
          <Box style={{ width: 360 }}>
            <Label htmlFor="map-workflow">Workflow</Label>
            <Select
              id="map-workflow"
              value={sid}
              onChange={(e) => {
                setSid(e.target.value);
                void load(e.target.value);
              }}
            >
              {
                workflows.map((w) => (
                  <Option key={w.sid} value={w.sid}>
                    {w.friendlyName}
                  </Option>
                )) as unknown as React.ReactElement
              }
            </Select>
          </Box>
        )}
        <Button
          variant="secondary"
          onClick={() => void load(sid)}
          disabled={state.kind === 'loading'}
        >
          Refresh
        </Button>
      </Box>
      {state.kind === 'loading' && (
        <Box display="flex" columnGap="space30" alignItems="center">
          <Spinner decorative={false} title="Drawing the workflow" />
          <Text as="span">Reading the workflow and its waiting tasks…</Text>
        </Box>
      )}
      {state.kind === 'error' && (
        <Alert variant="error">
          <Text as="p">{state.message}</Text>
        </Alert>
      )}
      {state.kind === 'done' && <Picture map={state.map} />}
    </Box>
  );
};

const tasks = (n: number): string => `${n} ${n === 1 ? 'task' : 'tasks'}`;

const Picture: React.FC<{ map: WorkflowMapResponse }> = ({ map }) => (
  <Box display="flex" flexDirection="column" rowGap="space40" data-testid="map">
    <Text as="p" fontWeight="fontWeightSemibold">
      {map.waiting === 0 ? 'No tasks are waiting' : `${tasks(map.waiting)} waiting`} in this
      workflow.
    </Text>
    {map.hasMore && (
      <Alert variant="warning">
        <Text as="p">More tasks are waiting. This shows the {map.waiting} oldest.</Text>
      </Alert>
    )}
    {map.elsewhere > 0 && (
      <Alert variant="warning">
        <Text as="p">
          {tasks(map.elsewhere)} not shown on the map: no step of this workflow has them now. See
          Stuck tasks.
        </Text>
      </Alert>
    )}
    <Text as="p" color="colorTextWeak">
      A new task goes to the first filter that matches it, from top to bottom.
    </Text>
    <Box
      as="ol"
      margin="space0"
      padding="space0"
      display="flex"
      flexDirection="column"
      rowGap="space40"
      overflowX="auto"
      style={{ listStyle: 'none' }}
    >
      {map.filters.map((f, i) => (
        <Row key={i} filter={f} number={i + 1} />
      ))}
    </Box>
    {!map.filters.some((f) => f.isDefault) && (
      <Alert variant="warning">
        <Text as="p">
          There is no default filter, so a task that no filter matches goes nowhere.
        </Text>
      </Alert>
    )}
  </Box>
);

const Row: React.FC<{ filter: MapFilter; number: number }> = ({ filter: f, number }) => (
  <Box as="li" display="flex" alignItems="stretch" data-testid={`map-filter-${number}`}>
    <Card width={250} filled>
      <Text as="p" fontWeight="fontWeightSemibold">
        {number}. {f.name}
      </Text>
      {f.isDefault ? (
        <Text as="p" color="colorTextWeak">
          Every task that no filter matches
        </Text>
      ) : (
        <Code>{f.expression ?? 'No rule'}</Code>
      )}
    </Card>
    {f.steps.map((s, i) => (
      <React.Fragment key={i}>
        <Arrow bare={i === 0}>{i > 0 && <MovesOn step={f.steps[i - 1] as MapStep} />}</Arrow>
        <Step step={s} number={i + 1} />
      </React.Fragment>
    ))}
    <Arrow>
      <Ending steps={f.steps} />
    </Arrow>
  </Box>
);

const Card: React.FC<{ width: number; filled?: boolean; alarm?: boolean }> = ({
  width,
  filled,
  alarm,
  children,
}) => (
  <Box
    display="flex"
    flexDirection="column"
    rowGap="space20"
    padding="space40"
    borderStyle="solid"
    borderWidth="borderWidth10"
    borderColor={alarm ? 'colorBorderError' : 'colorBorderWeaker'}
    borderRadius="borderRadius20"
    backgroundColor={filled ? 'colorBackground' : 'colorBackgroundBody'}
    style={{ width, flexShrink: 0 }}
  >
    {children}
  </Box>
);

const Arrow: React.FC<{ bare?: boolean }> = ({ bare, children }) => (
  <Box
    display="flex"
    flexDirection="column"
    justifyContent="center"
    alignItems="center"
    textAlign="center"
    paddingX="space30"
    style={{ width: bare ? 50 : 140, flexShrink: 0 }}
  >
    <Text as="span" aria-hidden="true" fontSize="fontSize50">
      →
    </Text>
    {children}
  </Box>
);

const Small: React.FC = ({ children }) => (
  <Text as="p" fontSize="fontSize20" color="colorTextWeak">
    {children}
  </Text>
);

const Step: React.FC<{ step: MapStep; number: number }> = ({ step: s, number }) => (
  <Card width={230} alarm={s.waiting > 0 && s.availableWorkers === 0}>
    <Text as="p" fontWeight="fontWeightSemibold">
      Step {number}: {s.queueName ?? 'a queue that does not exist'}
    </Text>
    <Small>
      {s.workers === 0
        ? 'No workers in this queue'
        : `${s.availableWorkers} of ${s.workers} ${s.workers === 1 ? 'worker' : 'workers'} available`}
    </Small>
    {s.rule && <Code>{s.rule}</Code>}
    {s.waiting > 0 && (
      <Box>
        <Badge as="span" variant={s.availableWorkers === 0 ? 'error' : 'warning'}>
          {tasks(s.waiting)} waiting, up to {formatDuration(s.oldestSeconds ?? 0)}
        </Badge>
      </Box>
    )}
  </Card>
);

/** What takes a task from one step to the next. */
const MovesOn: React.FC<{ step: MapStep }> = ({ step: s }) => (
  <>
    {s.timeoutSeconds !== null && <Small>after {formatDuration(s.timeoutSeconds)}</Small>}
    {s.skipIf && <Small>at once if nobody is free and {s.skipIf}</Small>}
    {s.timeoutSeconds === null && !s.skipIf && <Small>never: the step has no time limit</Small>}
  </>
);

const Ending: React.FC<{ steps: MapStep[] }> = ({ steps }) => {
  const last = steps[steps.length - 1];
  if (!last) return <Small>nowhere: this filter has no steps</Small>;
  return (
    <>
      <Small>
        {last.timeoutSeconds === null
          ? 'waits until someone takes it'
          : `canceled after ${formatDuration(last.timeoutSeconds)}`}
      </Small>
      {last.skipIf && <Small>next matching filter if nobody is free and {last.skipIf}</Small>}
    </>
  );
};
