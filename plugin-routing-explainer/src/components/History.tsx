import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Badge } from '@twilio-paste/core/badge';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Card } from '@twilio-paste/core/card';
import { Heading } from '@twilio-paste/core/heading';
import { Stack } from '@twilio-paste/core/stack';
import { Table, TBody, Td, Th, THead, Tr } from '@twilio-paste/core/table';
import { Text } from '@twilio-paste/core/text';
import { formatDuration, formatMoment } from '../format';
import type { Evidence, HistoryResponse, HistoryWorker, OfferResult } from '../types';
import { Code } from './Code';

const RESULT: Record<OfferResult, string> = {
  accepted: 'Accepted',
  rejected: 'Rejected',
  timeout: 'Not answered in time',
  canceled: 'Offer canceled',
  rescinded: 'Withdrawn: someone else accepted',
  failed: 'Offer failed',
  open: 'No answer recorded',
};
const REACHED = {
  start: 'First step',
  timeout: 'The step before timed out',
  skipped: 'The step before was skipped',
  other: 'Routed again',
} as const;
const VERDICT: Record<HistoryWorker['verdict'], string> = {
  offered: 'Was offered the task',
  could: 'Matched and was available',
  unavailable: 'Matched, but was not available',
  no_match: 'Did not match',
};

const Guess: React.FC<{ evidence: Evidence }> = ({ evidence }) =>
  evidence === 'guess' ? (
    <Badge as="span" variant="warning">
      guess
    </Badge>
  ) : null;

const seconds = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 1000;

/** What happened to a task that is no longer waiting, from TaskRouter's recorded events. */
export const History: React.FC<{ history: HistoryResponse }> = ({ history: h }) => {
  const [all, setAll] = React.useState(false);
  const matching = h.workers.filter((w) => w.verdict !== 'no_match');
  const rows = all ? h.workers : matching;
  const attributes = Object.keys(h.task.attributes).length > 0;
  return (
    <Box display="flex" flexDirection="column" rowGap="space70" data-testid="history">
      <Alert variant="neutral">
        <Text as="p" fontWeight="fontWeightSemibold" data-testid="history-summary">
          {h.summary}
        </Text>
      </Alert>

      <Box>
        <Heading as="h3" variant="heading40">
          Task {h.task.sid}
        </Heading>
        <Box display="flex" columnGap="space40" flexWrap="wrap" marginBottom="space30">
          <Badge as="span" variant="neutral">
            {h.task.outcome}
          </Badge>
          <Text as="span">Channel: {h.task.channel}</Text>
          <Text as="span">Workflow: {h.task.workflowName ?? 'unknown'}</Text>
          <Text as="span">Created: {formatMoment(h.task.createdAt)}</Text>
          {h.task.endedAt && <Text as="span">Ended: {formatMoment(h.task.endedAt)}</Text>}
        </Box>
        {attributes && (
          <>
            <Text as="p" fontSize="fontSize20" color="colorTextWeak">
              Task attributes the routing rules read
            </Text>
            <Code>{JSON.stringify(h.task.attributes)}</Code>
          </>
        )}
      </Box>

      <Box>
        <Heading as="h3" variant="heading40">
          Steps it went through
        </Heading>
        <Text as="p" color="colorTextWeak">
          With the rules as they were then, even if the workflow has changed since.
        </Text>
        {h.steps.length === 0 && <Text as="p">No routing step was recorded.</Text>}
        <Box marginTop="space40">
          <Stack orientation="vertical" spacing="space30">
            {h.steps.map((s, i) => (
              <Card key={`${s.at} ${i}`} padding="space40" data-testid={`history-step-${i}`}>
                <Text as="p" fontWeight="fontWeightSemibold">
                  {i + 1}. Queue {s.queueName ?? 'unknown'},{' '}
                  {s.isDefault ? 'default filter' : `filter ${s.filterName ?? 'unnamed'}`}
                </Text>
                <Text as="p" fontSize="fontSize20" color="colorTextWeak">
                  {REACHED[s.reachedBy]}. {formatMoment(s.at)}
                  {s.until && `, for ${formatDuration(seconds(s.at, s.until))}`}
                </Text>
                {s.filterExpression && (
                  <Box marginTop="space20">
                    <Text as="p" fontSize="fontSize20">
                      The task matched
                    </Text>
                    <Code>{s.filterExpression}</Code>
                  </Box>
                )}
                {(s.queueExpression ?? s.targetExpression) && (
                  <Box marginTop="space20">
                    <Text as="p" fontSize="fontSize20">
                      Workers had to match
                    </Text>
                    <Code>
                      {[s.queueExpression, s.targetExpression]
                        .filter(Boolean)
                        .map((e, _i, l) => (l.length > 1 ? `(${e})` : e))
                        .join(' AND ')}
                    </Code>
                  </Box>
                )}
              </Card>
            ))}
          </Stack>
        </Box>
      </Box>

      {h.offers.length > 0 && (
        <Box overflowX="auto">
          <Heading as="h3" variant="heading40">
            Who it was offered to
          </Heading>
          <Table aria-label="Offers">
            <THead>
              <Tr>
                <Th>When</Th>
                <Th>Worker</Th>
                <Th>Answer</Th>
                <Th>Why they matched</Th>
              </Tr>
            </THead>
            <TBody>
              {h.offers.map((o, i) => (
                <Tr key={`${o.at} ${i}`}>
                  <Td>{formatMoment(o.at)}</Td>
                  <Td>{o.workerName}</Td>
                  <Td>
                    {RESULT[o.result]}
                    {o.answeredAt && ` after ${formatDuration(seconds(o.at, o.answeredAt))}`}
                  </Td>
                  <Td>
                    {Object.keys(o.attributes).length > 0 ? (
                      <Code>{JSON.stringify(o.attributes)}</Code>
                    ) : (
                      '–'
                    )}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </Box>
      )}

      <Box>
        <Heading as="h3" variant="heading40">
          Workers at {formatMoment(h.decidedAt)}
        </Heading>
        {rows.length === 0 ? (
          <Text as="p">No worker matched the rules.</Text>
        ) : (
          <Box overflowX="auto">
            <Table aria-label="Workers at that moment">
              <THead>
                <Tr>
                  <Th>Worker</Th>
                  <Th>Activity then</Th>
                  <Th>Result</Th>
                </Tr>
              </THead>
              <TBody>
                {rows.map((w) => (
                  <Tr key={w.sid} data-testid={`past-${w.friendlyName}`}>
                    <Td>
                      {w.friendlyName}
                      {w.deleted && ' (deleted since)'}
                    </Td>
                    <Td>
                      {w.activityName} <Guess evidence={w.activityEvidence} />
                    </Td>
                    <Td>
                      {VERDICT[w.verdict]} <Guess evidence={w.attributesEvidence} />
                      {w.failingClauses.map((c) => (
                        <Text as="p" key={c} fontSize="fontSize20" color="colorTextWeak">
                          {c}
                        </Text>
                      ))}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </Box>
        )}
        {h.workers.length > matching.length && (
          <Box marginTop="space30">
            <Button variant="link" size="reset" onClick={() => setAll(!all)}>
              {all
                ? 'Hide workers who did not match'
                : `Show ${h.workers.length - matching.length} who did not match`}
            </Button>
          </Box>
        )}
        <Box marginTop="space40">
          {h.notes.map((n) => (
            <Text as="p" key={n} fontSize="fontSize20" color="colorTextWeak">
              {n}
            </Text>
          ))}
        </Box>
      </Box>
    </Box>
  );
};
