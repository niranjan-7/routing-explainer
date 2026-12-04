import * as React from 'react';
import { Badge } from '@twilio-paste/core/badge';
import { Box } from '@twilio-paste/core/box';
import { Heading } from '@twilio-paste/core/heading';
import { Text } from '@twilio-paste/core/text';
import { formatDuration } from '../format';
import type { RoutingReport } from '../types';
import { Code } from './Code';

export const TaskSummary: React.FC<{ report: RoutingReport }> = ({ report }) => {
  const t = report.task;
  const attrs = Object.keys(t.attributes).length > 0 ? JSON.stringify(t.attributes) : null;
  return (
    <Box>
      <Heading as="h3" variant="heading40">
        Task {t.sid}
      </Heading>
      <Box
        display="flex"
        columnGap="space40"
        flexWrap="wrap"
        alignItems="center"
        marginBottom="space30"
      >
        <Badge as="span" variant="neutral">
          {t.assignmentStatus}
        </Badge>
        <Text as="span">Channel: {t.channel}</Text>
        <Text as="span">Age: {formatDuration(t.ageSeconds)}</Text>
        <Text as="span">Priority: {t.priority}</Text>
        <Text as="span">Queue: {t.queueName ?? 'none'}</Text>
        <Text as="span">Workflow: {report.workflow.friendlyName}</Text>
      </Box>
      {attrs && (
        <Box>
          <Text as="p" fontSize="fontSize20" color="colorTextWeak">
            Task attributes used by the routing rules
          </Text>
          <Code>{attrs}</Code>
        </Box>
      )}
    </Box>
  );
};
