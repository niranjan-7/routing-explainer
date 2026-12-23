import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Table, TBody, Td, Th, THead, Tr } from '@twilio-paste/core/table';
import { Text } from '@twilio-paste/core/text';
import { CAUSES } from '../overview';
import type { TriedRoute, TriedTask, TryWorkflowResponse } from '../types';

const ORDER = { now: 0, later: 1, none: 2 } as const;
const EFFECT: Record<TriedTask['change'], string> = {
  now: 'Different right away',
  later: 'Different only if it keeps waiting',
  none: 'No difference',
};

const tasks = (n: number): string => `${n} ${n === 1 ? 'task' : 'tasks'}`;

/** Where the waiting tasks go before and after the edit, and mistakes the edit adds. */
export const TryResult: React.FC<{ result: TryWorkflowResponse }> = ({ result }) => {
  const [all, setAll] = React.useState(false);
  const count = (c: TriedTask['change']) => result.tasks.filter((t) => t.change === c).length;
  const sorted = [...result.tasks].sort((a, b) => ORDER[a.change] - ORDER[b.change]);
  const shown = all ? sorted : sorted.filter((t) => t.change !== 'none');
  const total = result.tasks.length;
  return (
    <Box display="flex" flexDirection="column" rowGap="space50">
      {result.newFindings.length > 0 && (
        <Alert
          variant={result.newFindings.some((f) => f.severity === 'error') ? 'error' : 'warning'}
        >
          <Text as="p" fontWeight="fontWeightSemibold">
            Check this before you save it
          </Text>
          {result.newFindings.map((f, i) => (
            <Text as="p" key={i}>
              {f.location}: {f.message} {f.hint}
            </Text>
          ))}
        </Alert>
      )}
      {total === 0 ? (
        <Text as="p">No tasks are waiting in this workflow, so there is nothing to compare.</Text>
      ) : (
        <>
          <Text as="p" fontWeight="fontWeightSemibold">
            Of {tasks(total)} waiting in this workflow, {count('now')} would be routed differently
            right away, {count('later')} only if they keep waiting, and {count('none')} the same.
          </Text>
          {result.hasMore && (
            <Text as="p">More tasks are waiting. This covers the {total} oldest.</Text>
          )}
          {shown.length > 0 && (
            <Box overflowX="auto">
              <Table aria-label="Tasks before and after the change">
                <THead>
                  <Tr>
                    <Th>Task</Th>
                    <Th>Channel</Th>
                    <Th>Now</Th>
                    <Th>With your change</Th>
                    <Th>Effect</Th>
                  </Tr>
                </THead>
                <TBody>
                  {shown.map((t) => (
                    <Tr key={t.sid} data-testid={`tried-${t.sid}`}>
                      <Td>
                        <code title={t.sid} style={{ whiteSpace: 'nowrap' }}>
                          …{t.sid.slice(-6)}
                        </code>
                      </Td>
                      <Td>{t.channel}</Td>
                      <Td>
                        <Route route={t.before} />
                      </Td>
                      <Td>
                        <Route route={t.after} />
                      </Td>
                      <Td>{EFFECT[t.change]}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </Box>
          )}
          {count('none') > 0 && (
            <Box>
              <Button variant="link" size="reset" onClick={() => setAll(!all)}>
                {all ? 'Hide tasks without a difference' : 'Show tasks without a difference too'}
              </Button>
            </Box>
          )}
        </>
      )}
      <Text as="p" color="colorTextWeak">
        Both columns treat each task as if it entered the workflow now. Saving a workflow in Twilio
        applies to new tasks; tasks already waiting stay where they are unless you ask TaskRouter to
        re-evaluate them.
      </Text>
    </Box>
  );
};

const Route: React.FC<{ route: TriedRoute }> = ({ route: r }) => {
  if (r.step === null) return <Text as="span">{r.summary}</Text>;
  const where = r.isDefault ? 'Default filter' : `${r.filterName ?? 'Filter'}, step ${r.step}`;
  return (
    <>
      <Text as="p" fontWeight="fontWeightSemibold">
        {r.queueName}
      </Text>
      <Text as="p">{where}</Text>
      <Text as="p" color="colorTextWeak">
        {CAUSES.find((c) => c.cause === r.cause)?.title}.
        {r.matchingWorkers > 0 && ` Matching workers: ${r.matchingWorkers}`}
        {r.matchingWorkers > 0 && r.cause !== 'not_checked' && `, free now: ${r.eligibleWorkers}`}
      </Text>
    </>
  );
};
