import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Heading } from '@twilio-paste/core/heading';
import { Spinner } from '@twilio-paste/core/spinner';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import type { TimelineResponse } from '../types';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; data: TimelineResponse };

const MARK = { info: '•', good: '✅', bad: '❌' } as const;
const time = (iso: string) => iso.slice(11, 19) + ' UTC';

/** What TaskRouter's own event log says happened to the task, oldest first. A failure here never hides the report. */
export const Timeline: React.FC<{ api: Api; taskSid: string }> = ({ api, taskSid }) => {
  const [state, setState] = React.useState<State>({ kind: 'loading' });

  React.useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    api
      .timeline(taskSid)
      .then((data) => live && setState({ kind: 'done', data }))
      .catch(
        (e: unknown) =>
          live &&
          setState({
            kind: 'error',
            message: e instanceof ApiError ? e.message : 'Could not load the timeline.',
          }),
      );
    return () => {
      live = false;
    };
  }, [api, taskSid]);

  return (
    <Box data-testid="timeline">
      <Heading as="h3" variant="heading40">
        Timeline
      </Heading>
      {state.kind === 'loading' && (
        <Box display="flex" columnGap="space30" alignItems="center">
          <Spinner decorative={false} title="Loading timeline" />
          <Text as="span">Loading TaskRouter events…</Text>
        </Box>
      )}
      {state.kind === 'error' && (
        <Alert variant="warning">
          <Text as="p">{state.message}</Text>
        </Alert>
      )}
      {state.kind === 'done' && (
        <>
          {state.data.note && <Text as="p">{state.data.note}</Text>}
          <Box as="ol" margin="space0" padding="space0" style={{ listStyle: 'none' }}>
            {state.data.events.map((e, i) => (
              <Box
                as="li"
                key={`${e.at}-${i}`}
                display="flex"
                columnGap="space40"
                paddingY="space20"
                borderLeftStyle="solid"
                borderLeftWidth="borderWidth20"
                borderColor={e.tone === 'bad' ? 'colorBorderError' : 'colorBorderWeaker'}
                paddingLeft="space40"
              >
                <Text as="span" color="colorTextWeak" style={{ minWidth: 90 }}>
                  {time(e.at)}
                </Text>
                <Text as="span" aria-hidden="true">
                  {MARK[e.tone]}
                </Text>
                <Text as="span">{e.label}</Text>
              </Box>
            ))}
          </Box>
        </>
      )}
    </Box>
  );
};
