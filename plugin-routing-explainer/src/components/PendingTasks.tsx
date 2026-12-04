import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Heading } from '@twilio-paste/core/heading';
import { Spinner } from '@twilio-paste/core/spinner';
import { Table, TBody, Td, Th, THead, Tr } from '@twilio-paste/core/table';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import { formatDuration } from '../format';
import type { PendingTasksResponse } from '../types';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; data: PendingTasksResponse };

/** Tasks still waiting to be routed, oldest first. */
export const PendingTasks: React.FC<{
  api: Api;
  selectedSid: string | null;
  onExplain: (sid: string) => void;
}> = ({ api, selectedSid, onExplain }) => {
  const [state, setState] = React.useState<State>({ kind: 'loading' });
  const request = React.useRef(0);

  const load = React.useCallback(async () => {
    const id = ++request.current;
    setState({ kind: 'loading' });
    try {
      const data = await api.pendingTasks();
      if (id === request.current) setState({ kind: 'done', data });
    } catch (e) {
      if (id === request.current) {
        setState({
          kind: 'error',
          message: e instanceof ApiError ? e.message : 'Could not load pending tasks.',
        });
      }
    }
  }, [api]);

  React.useEffect(() => {
    void load();
  }, [load]);

  return (
    <Box>
      <Box display="flex" alignItems="center" columnGap="space40">
        <Heading as="h3" variant="heading40" marginBottom="space0">
          Waiting tasks
        </Heading>
        <Button variant="link" size="reset" onClick={load} disabled={state.kind === 'loading'}>
          Refresh
        </Button>
      </Box>
      {state.kind === 'loading' && (
        <Box display="flex" columnGap="space30" alignItems="center">
          <Spinner decorative={false} title="Loading tasks" />
          <Text as="span">Loading waiting tasks…</Text>
        </Box>
      )}
      {state.kind === 'error' && (
        <Alert variant="error">
          <Text as="p">{state.message}</Text>
        </Alert>
      )}
      {state.kind === 'done' && state.data.tasks.length === 0 && (
        <Text as="p">No tasks are waiting to be routed right now.</Text>
      )}
      {state.kind === 'done' && state.data.tasks.length > 0 && (
        <Box overflowX="auto">
          <Table aria-label="Waiting tasks">
            <THead>
              <Tr>
                <Th>Task</Th>
                <Th>Channel</Th>
                <Th>Queue</Th>
                <Th>Waiting</Th>
                <Th>Priority</Th>
                <Th />
              </Tr>
            </THead>
            <TBody>
              {state.data.tasks.map((t) => (
                <Tr key={t.sid} data-testid={`pending-${t.sid}`}>
                  <Td>
                    <code>{t.sid}</code>
                  </Td>
                  <Td>{t.channel}</Td>
                  <Td>{t.queueName ?? '–'}</Td>
                  <Td>{formatDuration(t.ageSeconds)}</Td>
                  <Td>{t.priority}</Td>
                  <Td>
                    <Button
                      variant={t.sid === selectedSid ? 'primary' : 'secondary'}
                      size="small"
                      onClick={() => onExplain(t.sid)}
                    >
                      Explain
                    </Button>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          {state.data.hasMore && <Text as="p">Showing the 50 oldest waiting tasks.</Text>}
        </Box>
      )}
    </Box>
  );
};
