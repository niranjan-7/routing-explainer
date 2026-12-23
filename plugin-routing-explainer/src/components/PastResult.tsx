import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Table, TBody, Td, Th, THead, Tr } from '@twilio-paste/core/table';
import { Text } from '@twilio-paste/core/text';
import { formatDuration } from '../format';
import type { PastGroup, PastRoute, TryPastResponse } from '../types';
import { NewMistakes } from './NewMistakes';

const EFFECT: Record<PastGroup['change'], string> = {
  first: 'Different from the start',
  later: 'Different only after the first step',
};
const period = (days: number): string =>
  days === 1 ? 'the last 24 hours' : `the last ${days} days`;
const workers = (n: number): string => `${n} matching ${n === 1 ? 'worker' : 'workers'}`;

/** Where past tasks would have gone, with tasks that change in the same way counted together. */
export const PastResult: React.FC<{
  result: TryPastResponse;
  onExplain: (sid: string) => void;
}> = ({ result: r, onExplain }) => (
  <Box display="flex" flexDirection="column" rowGap="space50">
    <NewMistakes findings={r.newFindings} />
    {r.tried === 0 ? (
      <Text as="p">No tasks entered this workflow in {period(r.days)}.</Text>
    ) : (
      <Text as="p" fontWeight="fontWeightSemibold">
        Of {r.tried} {r.tried === 1 ? 'task' : 'tasks'} from {period(r.days)}, {r.first} would have
        gone to another queue or other workers from the start, {r.later} only after the first step,
        and {r.unchanged} the same way.
      </Text>
    )}
    {!r.complete && (
      <Alert variant="warning">
        <Text as="p">
          There were too many tasks to compare them all. These {r.tried} are only part of them.
        </Text>
      </Alert>
    )}
    {r.groups.length > 0 && (
      <Box overflowX="auto">
        <Table aria-label="Past tasks before and after the change">
          <THead>
            <Tr>
              <Th>Tasks</Th>
              <Th>Now</Th>
              <Th>With your change</Th>
              <Th>Effect</Th>
              <Th />
            </Tr>
          </THead>
          <TBody>
            {r.groups.map((g, i) => (
              <Tr key={i} data-testid={`past-group-${i}`}>
                <Td>{g.count}</Td>
                <Td>
                  <Route route={g.before} other={g.after} />
                </Td>
                <Td>
                  <Route route={g.after} other={g.before} />
                </Td>
                <Td>{EFFECT[g.change]}</Td>
                <Td>
                  <Button
                    variant="secondary"
                    size="small"
                    aria-label={`Explain ${g.exampleSid}, one of these tasks`}
                    onClick={() => onExplain(g.exampleSid)}
                  >
                    See one
                  </Button>
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      </Box>
    )}
    {r.hiddenGroups > 0 && (
      <Text as="p">{r.hiddenGroups} smaller groups are counted above but not listed.</Text>
    )}
    <Text as="p" color="colorTextWeak">
      This uses the attributes each task was created with, your workflow as it is saved now (even if
      it was different then), and your workers’ skills as they are today. Who was free at the time
      is not known.
    </Text>
  </Box>
);

/** `other` is the opposite column: a step's rule is shown only where the two differ. */
const Route: React.FC<{ route: PastRoute; other: PastRoute }> = ({ route, other }) => {
  if (route.steps.length === 0)
    return (
      <Text as="span">
        {route.filterName ? `${route.filterName}: no steps` : 'No filter takes these tasks'}
      </Text>
    );
  return (
    <>
      <Text as="p" fontWeight="fontWeightSemibold">
        {route.isDefault ? 'Default filter' : route.filterName}
      </Text>
      {route.steps.map((s, i) => (
        <Box key={i}>
          <Text as="p">
            {i + 1}. {s.queueName}, {workers(s.matchingWorkers)}
            {s.timeoutSeconds !== null && `, for ${formatDuration(s.timeoutSeconds)}`}
          </Text>
          {other.steps[i] && other.steps[i]?.rule !== s.rule && (
            <Text as="p" color="colorTextWeak">
              {s.rule ? `Only workers with ${s.rule}` : 'Everyone in the queue'}
            </Text>
          )}
          {s.skipIf && (
            <Text as="p" color="colorTextWeak">
              Skipped if nobody is free and {s.skipIf}
            </Text>
          )}
        </Box>
      ))}
    </>
  );
};
