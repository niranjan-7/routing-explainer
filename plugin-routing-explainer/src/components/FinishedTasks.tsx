import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Spinner } from '@twilio-paste/core/spinner';
import { Table, TBody, Td, Th, THead, Tr } from '@twilio-paste/core/table';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import { formatMoment } from '../format';
import type { FinishedTasksResponse } from '../types';

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; data: FinishedTasksResponse };

const OUTCOME = { completed: 'Completed', canceled: 'Canceled', deleted: 'Deleted' } as const;

/** The most recently finished tasks. Loads the first time its tab is opened. */
export const FinishedTasks: React.FC<{
  api: Api;
  active: boolean;
  onExplain: (sid: string) => void;
}> = ({ api, active, onExplain }) => {
  const [state, setState] = React.useState<State>({ kind: 'idle' });

  const load = React.useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'done', data: await api.finished() });
    } catch (e) {
      setState({
        kind: 'error',
        message: e instanceof ApiError ? e.message : 'Could not load finished tasks.',
      });
    }
  }, [api]);

  React.useEffect(() => {
    if (active && state.kind === 'idle') void load();
  }, [active, state.kind, load]);

  return (
    <Box display="flex" flexDirection="column" rowGap="space50">
      <Box display="flex" alignItems="center" columnGap="space40">
        <Text as="p">
          The latest finished tasks. Pick one to see who it went to and why. For an older one, paste
          its SID under &quot;Explain a task&quot;.
        </Text>
        <Button variant="link" size="reset" onClick={load} disabled={state.kind === 'loading'}>
          Refresh
        </Button>
      </Box>
      {state.kind === 'loading' && (
        <Box display="flex" columnGap="space30" alignItems="center">
          <Spinner decorative={false} title="Loading finished tasks" />
          <Text as="span">Loading finished tasks…</Text>
        </Box>
      )}
      {state.kind === 'error' && (
        <Alert variant="error">
          <Text as="p">{state.message}</Text>
        </Alert>
      )}
      {state.kind === 'done' && state.data.tasks.length === 0 && (
        <Text as="p">No tasks finished in the last 30 days.</Text>
      )}
      {state.kind === 'done' && state.data.tasks.length > 0 && (
        <Box overflowX="auto">
          <Table aria-label="Finished tasks">
            <THead>
              <Tr>
                <Th>Finished</Th>
                <Th>Outcome</Th>
                <Th>Task</Th>
                <Th>Channel</Th>
                <Th>Last queue</Th>
                <Th>Workflow</Th>
                <Th />
              </Tr>
            </THead>
            <TBody>
              {state.data.tasks.map((t) => (
                <Tr key={t.sid} data-testid={`finished-${t.sid}`}>
                  <Td>{formatMoment(t.endedAt)}</Td>
                  <Td>
                    {OUTCOME[t.outcome]}
                    {t.reason && (
                      <Text as="p" fontSize="fontSize20" color="colorTextWeak">
                        {t.reason}
                      </Text>
                    )}
                  </Td>
                  <Td>
                    <code title={t.sid} style={{ whiteSpace: 'nowrap' }}>
                      …{t.sid.slice(-6)}
                    </code>
                  </Td>
                  <Td>{t.channel}</Td>
                  <Td>{t.queueName ?? '–'}</Td>
                  <Td>{t.workflowName ?? '–'}</Td>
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
            </TBody>
          </Table>
        </Box>
      )}
    </Box>
  );
};
