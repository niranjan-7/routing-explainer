import * as React from 'react';
import { Badge } from '@twilio-paste/core/badge';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Disclosure, DisclosureContent, DisclosureHeading } from '@twilio-paste/core/disclosure';
import { HelpText } from '@twilio-paste/core/help-text';
import { Input } from '@twilio-paste/core/input';
import { Label } from '@twilio-paste/core/label';
import { Option, Select } from '@twilio-paste/core/select';
import { Text } from '@twilio-paste/core/text';
import type { WorkflowsResponse } from '../types';
import {
  addFilter,
  addStep,
  editDefault,
  editFilter,
  editStep,
  filtersOf,
  moveUp,
  removeFilter,
  removeStep,
  type Filter,
  type Target,
  type WorkflowConfig,
} from '../workflow';

type Queues = WorkflowsResponse['queues'];

export const WorkflowEditor: React.FC<{
  config: WorkflowConfig;
  original: WorkflowConfig;
  queues: Queues;
  onChange: (next: WorkflowConfig) => void;
}> = ({ config, original, queues, onChange }) => {
  const filters = filtersOf(config);
  const saved = new Set(filtersOf(original).map((f) => JSON.stringify(f)));
  const firstQueue = queues[0]?.sid ?? '';
  return (
    <Box display="flex" flexDirection="column" rowGap="space40">
      <Text as="p" color="colorTextWeak">
        TaskRouter uses the first filter that matches a task, from top to bottom.
      </Text>
      {filters.map((f, i) => (
        <Disclosure key={i} variant="contained">
          <DisclosureHeading as="h3" variant="heading50">
            {i + 1}. {f.filter_friendly_name || 'Filter without a name'}{' '}
            {!saved.has(JSON.stringify(f)) && (
              <Badge as="span" variant="new">
                Edited
              </Badge>
            )}
          </DisclosureHeading>
          <DisclosureContent>
            <FilterFields
              index={i}
              filter={f}
              queues={queues}
              onEdit={(change) => onChange(editFilter(config, i, change))}
              onEditStep={(s, change) => onChange(editStep(config, i, s, change))}
              onRemoveStep={(s) => onChange(removeStep(config, i, s))}
            />
            <Box display="flex" columnGap="space40" marginTop="space50">
              <Button
                variant="secondary"
                size="small"
                onClick={() => onChange(addStep(config, i, firstQueue))}
              >
                Add step
              </Button>
              <Button
                variant="secondary"
                size="small"
                disabled={i === 0}
                onClick={() => onChange(moveUp(config, i))}
              >
                Move filter up
              </Button>
              <Button
                variant="destructive_secondary"
                size="small"
                onClick={() => onChange(removeFilter(config, i))}
              >
                Remove filter
              </Button>
            </Box>
          </DisclosureContent>
        </Disclosure>
      ))}
      <Box>
        <Button
          variant="secondary"
          size="small"
          onClick={() => onChange(addFilter(config, firstQueue))}
        >
          Add filter
        </Button>
      </Box>
      <Box style={{ maxWidth: 480 }}>
        <QueueSelect
          id="try-default"
          label="Default queue, for tasks no filter matches"
          value={config.task_routing.default_filter?.queue ?? ''}
          empty="No default filter"
          queues={queues}
          onChange={(queue) => onChange(editDefault(config, queue))}
        />
      </Box>
    </Box>
  );
};

const FilterFields: React.FC<{
  index: number;
  filter: Filter;
  queues: Queues;
  onEdit: (change: Partial<Filter>) => void;
  onEditStep: (step: number, change: Partial<Target>) => void;
  onRemoveStep: (step: number) => void;
}> = ({ index, filter, queues, onEdit, onEditStep, onRemoveStep }) => {
  const id = `try-f${index}`;
  return (
    <Box display="flex" flexDirection="column" rowGap="space50">
      <TextField
        id={`${id}-name`}
        label="Name"
        value={filter.filter_friendly_name}
        onChange={(v) => onEdit({ filter_friendly_name: v })}
      />
      <TextField
        id={`${id}-expression`}
        label="Which tasks"
        help={'For example: language == "fr" AND tier != "gold"'}
        value={filter.expression}
        onChange={(v) => onEdit({ expression: v })}
      />
      {(filter.targets ?? []).map((t, s) => (
        <Box
          key={s}
          as="fieldset"
          margin="space0"
          padding="space50"
          borderStyle="solid"
          borderWidth="borderWidth10"
          borderColor="colorBorderWeaker"
          borderRadius="borderRadius20"
          display="flex"
          flexDirection="column"
          rowGap="space40"
          data-testid={`${id}-step${s}`}
        >
          <Box display="flex" justifyContent="space-between">
            <Text as="span" fontWeight="fontWeightSemibold">
              Step {s + 1}
            </Text>
            <Button
              variant="destructive_link"
              size="reset"
              aria-label={`Remove step ${s + 1}`}
              onClick={() => onRemoveStep(s)}
            >
              Remove
            </Button>
          </Box>
          <QueueSelect
            id={`${id}-s${s}-queue`}
            label="Queue"
            value={t.queue ?? ''}
            empty={s === 0 ? 'No queue' : 'Same as the step before'}
            queues={queues}
            onChange={(queue) => onEditStep(s, { queue })}
          />
          <TextField
            id={`${id}-s${s}-expression`}
            label="Which workers"
            help="Leave empty for everyone in the queue. For example: worker.level >= 4"
            value={t.expression}
            onChange={(v) => onEditStep(s, { expression: v })}
          />
          <TextField
            id={`${id}-s${s}-skip`}
            label="Skip this step if"
            help="For example: workers.available == 0"
            value={t.skip_if}
            onChange={(v) => onEditStep(s, { skip_if: v })}
          />
          <TextField
            id={`${id}-s${s}-timeout`}
            label="Seconds before moving on"
            help={
              // Seen on live TaskRouter on 2026-12-22, although the docs say otherwise.
              s === (filter.targets ?? []).length - 1
                ? 'This is the last step: after this time TaskRouter cancels the task. Leave empty to keep waiting.'
                : 'Leave empty to keep waiting on this step.'
            }
            value={t.timeout === undefined ? '' : String(t.timeout)}
            onChange={(v) => {
              if (/^\d{0,7}$/.test(v)) onEditStep(s, { timeout: v ? Number(v) : undefined });
            }}
          />
        </Box>
      ))}
    </Box>
  );
};

const TextField: React.FC<{
  id: string;
  label: string;
  help?: string;
  value: string | undefined;
  onChange: (value: string) => void;
}> = ({ id, label, help, value, onChange }) => (
  <Box>
    <Label htmlFor={id}>{label}</Label>
    <Input
      id={id}
      type="text"
      value={value ?? ''}
      autoComplete="off"
      spellCheck={false}
      aria-describedby={help ? `${id}-help` : undefined}
      onChange={(e) => onChange(e.target.value)}
    />
    {help && <HelpText id={`${id}-help`}>{help}</HelpText>}
  </Box>
);

const QueueSelect: React.FC<{
  id: string;
  label: string;
  value: string;
  empty: string;
  queues: Queues;
  onChange: (sid: string) => void;
}> = ({ id, label, value, empty, queues, onChange }) => (
  <Box>
    <Label htmlFor={id}>{label}</Label>
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <Option value="">{empty}</Option>
      {
        [
          ...queues,
          // A queue that was deleted must stay visible instead of showing as another one.
          ...(value && !queues.some((q) => q.sid === value)
            ? [{ sid: value, friendlyName: `${value} (does not exist)` }]
            : []),
        ].map((q) => (
          <Option key={q.sid} value={q.sid}>
            {q.friendlyName}
          </Option>
        )) as unknown as React.ReactElement
      }
    </Select>
  </Box>
);
