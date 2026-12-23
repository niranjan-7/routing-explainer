import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Heading } from '@twilio-paste/core/heading';
import { Spinner } from '@twilio-paste/core/spinner';
import { Table, TBody, Td, Th, THead, Tr } from '@twilio-paste/core/table';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import { AlertSettings } from './AlertSettings';
import { formatDuration } from '../format';
import { groupByCause, type CauseGroup, type QueueGroup } from '../overview';
import type { OverviewResponse } from '../types';

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; data: OverviewResponse };

const SHOWN = 5;

/** Every waiting task grouped by why it waits. Loads the first time its tab is opened. */
export const Overview: React.FC<{
  api: Api;
  active: boolean;
  onExplain: (sid: string) => void;
}> = ({ api, active, onExplain }) => {
  const [state, setState] = React.useState<State>({ kind: 'idle' });

  const load = React.useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'done', data: await api.overview() });
    } catch (e) {
      setState({
        kind: 'error',
        message: e instanceof ApiError ? e.message : 'Could not check the waiting tasks.',
      });
    }
  }, [api]);

  React.useEffect(() => {
    if (active && state.kind === 'idle') void load();
  }, [active, state.kind, load]);

  const total = state.kind === 'done' ? state.data.tasks.length : 0;
  return (
    <Box display="flex" flexDirection="column" rowGap="space50">
      <Box display="flex" alignItems="center" columnGap="space40">
        <Text as="p">Why every waiting task is waiting, grouped by cause.</Text>
        <Button variant="link" size="reset" onClick={load} disabled={state.kind === 'loading'}>
          Refresh
        </Button>
      </Box>
      <AlertSettings />
      {state.kind === 'loading' && (
        <Box display="flex" columnGap="space30" alignItems="center">
          <Spinner decorative={false} title="Checking waiting tasks" />
          <Text as="span">Checking every waiting task…</Text>
        </Box>
      )}
      {state.kind === 'error' && (
        <Alert variant="error">
          <Text as="p">{state.message}</Text>
        </Alert>
      )}
      {state.kind === 'done' && total === 0 && (
        <Text as="p">No tasks are waiting to be routed right now.</Text>
      )}
      {state.kind === 'done' && total > 0 && (
        <Box display="flex" flexDirection="column" rowGap="space70" data-testid="overview">
          {state.data.hasMore && (
            <Alert variant="warning">
              <Text as="p">More tasks are waiting. This covers the {total} oldest.</Text>
            </Alert>
          )}
          {groupByCause(state.data.tasks).map((g) => (
            <Cause key={g.cause} group={g} total={total} onExplain={onExplain} />
          ))}
        </Box>
      )}
    </Box>
  );
};

const Cause: React.FC<{
  group: CauseGroup;
  total: number;
  onExplain: (sid: string) => void;
}> = ({ group, total, onExplain }) => (
  <Box as="section" data-testid={`cause-${group.cause}`}>
    <Heading as="h3" variant="heading40" marginBottom="space0">
      {group.title}: {group.count} of {total}
    </Heading>
    <Text as="p" color="colorTextWeak">
      {group.hint}
    </Text>
    <Box overflowX="auto" marginTop="space40">
      <Table aria-label={group.title}>
        <THead>
          <Tr>
            <Th>Queue</Th>
            <Th>Task</Th>
            <Th>Channel</Th>
            <Th>Waiting</Th>
            <Th>Why</Th>
            <Th />
          </Tr>
        </THead>
        <TBody>
          {group.queues.map((q) => (
            <Queue key={q.queueName} queue={q} onExplain={onExplain} />
          ))}
        </TBody>
      </Table>
    </Box>
  </Box>
);

const Queue: React.FC<{ queue: QueueGroup; onExplain: (sid: string) => void }> = ({
  queue: { queueName, tasks },
  onExplain,
}) => {
  const [all, setAll] = React.useState(false);
  const shown = all ? tasks : tasks.slice(0, SHOWN);
  return (
    <>
      {shown.map((t, i) => (
        <Tr key={t.sid} data-testid={`stuck-${t.sid}`}>
          <Td>
            {i === 0 && (
              <Text as="span" fontWeight="fontWeightSemibold">
                {queueName} ({tasks.length})
              </Text>
            )}
          </Td>
          <Td>
            <code title={t.sid} style={{ whiteSpace: 'nowrap' }}>
              …{t.sid.slice(-6)}
            </code>
          </Td>
          <Td>{t.channel}</Td>
          <Td>{formatDuration(t.ageSeconds)}</Td>
          <Td>{t.summary}</Td>
          <Td>
            <Button
              variant="secondary"
              size="small"
              aria-label={`Explain ${t.sid}`}
              onClick={() => onExplain(t.sid)}
            >
              Explain
            </Button>
          </Td>
        </Tr>
      ))}
      {tasks.length > SHOWN && (
        <Tr>
          <Td colSpan={6}>
            <Button variant="link" size="reset" onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `Show all ${tasks.length} in ${queueName}`}
            </Button>
          </Td>
        </Tr>
      )}
    </>
  );
};
