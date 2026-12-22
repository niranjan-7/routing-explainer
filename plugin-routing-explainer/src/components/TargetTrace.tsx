import * as React from 'react';
import { Badge } from '@twilio-paste/core/badge';
import { Box } from '@twilio-paste/core/box';
import { Card } from '@twilio-paste/core/card';
import { Heading } from '@twilio-paste/core/heading';
import { Stack } from '@twilio-paste/core/stack';
import { Text } from '@twilio-paste/core/text';
import { formatDuration, STATUS_LABEL } from '../format';
import type { QueueFinding, TargetStatus, TargetTraceEntry } from '../types';
import { Code } from './Code';

const VARIANT: Record<TargetStatus, 'new' | 'neutral' | 'warning' | 'default'> = {
  current: 'new',
  passed: 'neutral',
  skipped: 'warning',
  upcoming: 'default',
};

/** The matched filter's steps, with the combined worker expression and where the task is now. */
export const TargetTrace: React.FC<{ targets: TargetTraceEntry[]; queues: QueueFinding[] }> = ({
  targets,
  queues,
}) => {
  if (targets.length === 0) {
    return <Text as="p">The matching filter has no routing steps.</Text>;
  }
  const severalFilters = targets.some((t) => t.filterIndex !== targets[0]?.filterIndex);
  return (
    <Box>
      <Heading as="h3" variant="heading40">
        Routing steps
      </Heading>
      <Stack orientation="vertical" spacing="space30">
        {targets.map((t) => {
          const q = queues.find((x) => x.queueSid === t.queueSid);
          return (
            <Card key={t.index} padding="space40" data-testid={`target-${t.index}`}>
              <Box display="flex" alignItems="center" columnGap="space30" flexWrap="wrap">
                <Text as="span" fontWeight="fontWeightSemibold">
                  Step {t.index + 1}: queue {t.queueName}
                  {severalFilters &&
                    ` (${t.filterIndex === null ? 'default filter' : `filter ${t.filterIndex + 1}: ${t.filterName ?? 'unnamed'}`})`}
                </Text>
                <Badge as="span" variant={VARIANT[t.status]}>
                  {STATUS_LABEL[t.status]}
                </Badge>
              </Box>
              <Text as="p" fontSize="fontSize20" color="colorTextWeak">
                Workers must satisfy both the queue expression and the step expression
              </Text>
              <Code>{t.combinedExpression}</Code>
              <Box display="flex" columnGap="space50" flexWrap="wrap" marginTop="space20">
                {t.skipIf && (
                  <Text as="span" fontSize="fontSize20">
                    Skip if <code>{t.skipIf}</code>:{' '}
                    {t.skipIfResult === null
                      ? 'could not evaluate'
                      : t.skipIfResult
                        ? 'true'
                        : 'false'}
                  </Text>
                )}
                <Text as="span" fontSize="fontSize20">
                  {t.timeoutSeconds === null
                    ? 'No timeout'
                    : `Timeout ${formatDuration(t.timeoutSeconds)} (active ${formatDuration(t.startsAtSeconds)} to ${formatDuration(t.endsAtSeconds ?? 0)})${t.lastOfFilter ? ', then TaskRouter cancels the task' : ''}`}
                </Text>
              </Box>
              {q && (
                <Box marginTop="space20">
                  <Text as="p" fontSize="fontSize20">
                    {q.matchingWorkers} worker{q.matchingWorkers === 1 ? '' : 's'} match this queue,{' '}
                    {q.availableMatchingWorkers} in an available activity
                    {q.position !== null && ` · task is #${q.position} in the queue`}
                  </Text>
                  {q.problems.map((p) => (
                    <Text as="p" key={p} color="colorTextError" fontSize="fontSize20">
                      ⚠ {p}
                    </Text>
                  ))}
                </Box>
              )}
            </Card>
          );
        })}
      </Stack>
    </Box>
  );
};
