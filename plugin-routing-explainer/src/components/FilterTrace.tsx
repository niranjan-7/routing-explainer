import * as React from 'react';
import { Badge } from '@twilio-paste/core/badge';
import { Box } from '@twilio-paste/core/box';
import { Card } from '@twilio-paste/core/card';
import { Heading } from '@twilio-paste/core/heading';
import { Stack } from '@twilio-paste/core/stack';
import { Text } from '@twilio-paste/core/text';
import type { FilterTraceEntry } from '../types';
import { Code } from './Code';

/** Each workflow filter in order, with whether the task matched and which clauses failed. */
export const FilterTrace: React.FC<{ entries: FilterTraceEntry[] }> = ({ entries }) => {
  if (entries.length === 0) {
    return <Text as="p">This workflow has no filters.</Text>;
  }
  return (
    <Box>
      <Heading as="h3" variant="heading40">
        Which filter matched
      </Heading>
      <Stack orientation="vertical" spacing="space30">
        {entries.map((f, i) => (
          <Card
            key={`${f.kind}-${f.index ?? 'default'}`}
            padding="space40"
            data-testid={`filter-${i}`}
          >
            <Box display="flex" alignItems="center" columnGap="space30" flexWrap="wrap">
              <Text as="span" aria-hidden="true">
                {f.kind === 'default'
                  ? f.winner || f.fallback
                    ? '➡️'
                    : '·'
                  : f.matched
                    ? '✅'
                    : '❌'}
              </Text>
              <Text as="span" fontWeight="fontWeightSemibold">
                {f.kind === 'default'
                  ? 'Default filter'
                  : `Filter ${(f.index ?? 0) + 1}: ${f.friendlyName ?? 'unnamed'}`}
              </Text>
              {f.kind === 'filter' && (
                <Badge as="span" variant={f.matched ? 'success' : 'error'}>
                  {f.matched ? 'Task matches' : 'No match'}
                </Badge>
              )}
              {f.winner && (
                <Badge as="span" variant="new">
                  Used by TaskRouter
                </Badge>
              )}
              {f.fallback && (
                <Text as="span" color="colorTextWeak" fontSize="fontSize20">
                  Used if the last step before it is skipped
                </Text>
              )}
              {f.kind === 'filter' && f.matched && !f.winner && !f.fallback && (
                <Text as="span" color="colorTextWeak" fontSize="fontSize20">
                  Matches too, but an earlier filter won
                </Text>
              )}
              {f.kind === 'default' && !f.winner && !f.fallback && (
                <Text as="span" color="colorTextWeak" fontSize="fontSize20">
                  Only used when no filter matches
                </Text>
              )}
            </Box>
            {f.expression && <Code>{f.expression}</Code>}
            {f.parseError && (
              <Text as="p" color="colorTextError">
                This expression cannot be parsed: {f.parseError}
              </Text>
            )}
            {!f.matched && f.failingClauses.length > 0 && (
              <Box marginTop="space20">
                <Text as="p" fontSize="fontSize20" color="colorTextWeak">
                  Failed because
                </Text>
                {f.failingClauses.map((c) => (
                  <Code key={c}>{c}</Code>
                ))}
              </Box>
            )}
          </Card>
        ))}
      </Stack>
    </Box>
  );
};
