import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Stack } from '@twilio-paste/core/stack';
import { Text } from '@twilio-paste/core/text';
import type { RoutingReport } from '../types';

/** The one-line answer, plus anything the report is unsure about. */
export const VerdictBanner: React.FC<{ report: RoutingReport }> = ({ report }) => {
  const waiting =
    report.task.assignmentStatus === 'pending' || report.task.assignmentStatus === 'reserved';
  const stuck = waiting && report.verdict.eligibleWorkers === 0;
  return (
    <Stack orientation="vertical" spacing="space30">
      <Alert variant={stuck ? 'error' : 'neutral'}>
        <Text as="p" fontWeight="fontWeightSemibold" data-testid="verdict">
          {report.verdict.summary}
        </Text>
      </Alert>
      {report.warnings.map((w) => (
        <Alert key={w} variant="warning">
          <Text as="p">{w}</Text>
        </Alert>
      ))}
    </Stack>
  );
};
