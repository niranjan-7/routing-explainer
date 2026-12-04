import * as React from 'react';
import { Box } from '@twilio-paste/core/box';
import { Heading } from '@twilio-paste/core/heading';
import { Label } from '@twilio-paste/core/label';
import { Option, Select } from '@twilio-paste/core/select';
import { Table, TBody, Td, Th, THead, Tr } from '@twilio-paste/core/table';
import { Text } from '@twilio-paste/core/text';
import { reasonText } from '../format';
import {
  classify,
  countByClass,
  filterRows,
  sortRows,
  type ShowMode,
  type SortKey,
} from '../matrix';
import type { TargetTraceEntry, WorkerCell, WorkerRow } from '../types';

const Cell: React.FC<{ cell: WorkerCell | undefined }> = ({ cell }) => {
  if (!cell) return <Text as="span">–</Text>;
  if (cell.eligible) {
    return (
      <Text as="span" fontWeight="fontWeightSemibold">
        <span aria-hidden="true">✅ </span>Can take it
      </Text>
    );
  }
  return (
    <Box as="ul" margin="space0" padding="space0" style={{ listStyle: 'none' }}>
      {cell.reasons.map((r, i) => (
        <Box as="li" key={i} marginBottom="space10">
          <Text as="span" fontSize="fontSize20">
            <span aria-hidden="true">❌ </span>
            {reasonText(r)}
          </Text>
        </Box>
      ))}
    </Box>
  );
};

/** Every worker against every step, with the reason each one is or is not eligible. */
export const WorkerMatrix: React.FC<{
  workers: WorkerRow[];
  targets: TargetTraceEntry[];
  focusTarget: number | null;
}> = ({ workers, targets, focusTarget }) => {
  const [mode, setMode] = React.useState<ShowMode>('all');
  const [sort, setSort] = React.useState<SortKey>('status');
  const focus = focusTarget ?? 0;

  if (workers.length === 0) {
    return (
      <Box>
        <Heading as="h3" variant="heading40">
          Workers
        </Heading>
        <Text as="p">This workspace has no workers.</Text>
      </Box>
    );
  }

  const rows = sortRows(filterRows(workers, mode, focus), sort, focus);
  const counts = countByClass(workers, focus);
  const step = targets[focus];

  return (
    <Box>
      <Heading as="h3" variant="heading40">
        Workers
      </Heading>
      <Text as="p" data-testid="matrix-counts">
        {step ? `Step ${focus + 1} (${step.queueName}): ` : ''}
        {counts.eligible} can take it · {counts.near_miss} near-miss (match the expressions but are
        held back) · {counts.blocked} do not match
      </Text>
      <Box display="flex" columnGap="space50" flexWrap="wrap" marginBottom="space30">
        <Box>
          <Label htmlFor="matrix-show">Show</Label>
          <Select
            id="matrix-show"
            value={mode}
            onChange={(e) => setMode(e.target.value as ShowMode)}
          >
            <Option value="all">All workers</Option>
            <Option value="eligible">Only ✅ eligible</Option>
            <Option value="near_miss">Only near-misses</Option>
          </Select>
        </Box>
        <Box>
          <Label htmlFor="matrix-sort">Sort by</Label>
          <Select
            id="matrix-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
          >
            <Option value="status">Eligibility</Option>
            <Option value="name">Name</Option>
            <Option value="activity">Activity</Option>
          </Select>
        </Box>
      </Box>
      {rows.length === 0 ? (
        <Text as="p">No workers match this filter for step {focus + 1}.</Text>
      ) : (
        <Box overflowX="auto">
          <Table aria-label="Workers by routing step">
            <THead>
              <Tr>
                <Th>Worker</Th>
                {targets.map((t) => (
                  <Th key={t.index}>
                    Step {t.index + 1}: {t.queueName}
                    {t.index === focus ? ' (shown)' : ''}
                  </Th>
                ))}
              </Tr>
            </THead>
            <TBody>
              {rows.map((w) => (
                <Tr
                  key={w.sid}
                  data-testid={`worker-${w.friendlyName}`}
                  data-class={w.cells[focus] ? classify(w.cells[focus] as WorkerCell) : 'none'}
                >
                  <Td>
                    <Text as="span" fontWeight="fontWeightSemibold">
                      {w.friendlyName}
                    </Text>
                    <Text as="p" fontSize="fontSize20" color="colorTextWeak">
                      {w.activityName}
                    </Text>
                  </Td>
                  {targets.map((t) => (
                    <Td key={t.index}>
                      <Cell cell={w.cells[t.index]} />
                    </Td>
                  ))}
                </Tr>
              ))}
            </TBody>
          </Table>
        </Box>
      )}
    </Box>
  );
};
