import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Heading } from '@twilio-paste/core/heading';
import { HelpText } from '@twilio-paste/core/help-text';
import { Input } from '@twilio-paste/core/input';
import { Label } from '@twilio-paste/core/label';
import { Option, Select } from '@twilio-paste/core/select';
import { Table, TBody, Td, Th, THead, Tr } from '@twilio-paste/core/table';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import { reasonText } from '../format';
import type { RoutingReport, SuggestResponse, WhatIfResponse, WorkerCell } from '../types';
import {
  differences,
  fixText,
  fixToDrafts,
  parseValue,
  readAttribute,
  showValue,
  toChanges,
  type Draft,
} from '../whatif';

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; result: WhatIfResponse };

type Suggestions =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; data: SuggestResponse };

const answer = (c: WorkerCell | undefined): string =>
  !c ? 'No active step' : c.eligible ? 'Can take it' : c.reasons.map(reasonText).join('; ');

/** Try changes to workers or the task and see what the answer would be. Saves nothing. */
export const WhatIfPanel: React.FC<{ api: Api; report: RoutingReport }> = ({ api, report }) => {
  const { attributeNames: names, activities } = report;
  const channel = report.task.channel;
  const workers = React.useMemo(
    () => [...report.workers].sort((a, b) => a.friendlyName.localeCompare(b.friendlyName)),
    [report],
  );
  const [target, setTarget] = React.useState(workers[0]?.sid ?? 'task');
  const worker = workers.find((w) => w.sid === target);

  const fieldsFor = (t: string): { field: Draft['field']; label: string }[] => [
    ...(t === 'task'
      ? []
      : [
          { field: 'activity' as const, label: 'Activity' },
          { field: 'capacity' as const, label: `Capacity for ${channel}` },
          { field: 'channel' as const, label: `Accepts ${channel}` },
        ]),
    ...(t === 'task' ? names.task : names.worker).map((n) => ({
      field: `attr:${n}` as const,
      label: n,
    })),
  ];
  const currentValue = (t: string, f: Draft['field']): string => {
    const w = workers.find((x) => x.sid === t);
    if (f === 'activity') return activities.find((a) => a.available)?.sid ?? '';
    if (f === 'capacity') return '1';
    if (f === 'channel') return 'true';
    return showValue(readAttribute(w ? w.attributes : report.task.attributes, f.slice(5)));
  };

  const [field, setField] = React.useState<Draft['field'] | ''>(
    () => fieldsFor(target)[0]?.field ?? '',
  );
  const [value, setValue] = React.useState(() => (field ? currentValue(target, field) : ''));
  const [error, setError] = React.useState<string | null>(null);
  const [drafts, setDrafts] = React.useState<Draft[]>([]);
  const [state, setState] = React.useState<State>({ kind: 'idle' });
  const [ideas, setIdeas] = React.useState<Suggestions>({ kind: 'idle' });
  const request = React.useRef(0);

  const choose = (t: string, f: Draft['field'] | ''): void => {
    setTarget(t);
    setField(f);
    setValue(f ? currentValue(t, f) : '');
    setError(null);
  };
  const editDrafts = (next: Draft[]): void => {
    request.current++; // an answer still on its way is about the old list
    setDrafts(next);
    setState({ kind: 'idle' });
  };

  const add = (): void => {
    if (!field) return;
    let parsed: Draft['value'];
    let shown = value;
    if (field === 'activity') {
      parsed = value;
      shown = activities.find((a) => a.sid === value)?.friendlyName ?? value;
    } else if (field === 'channel') {
      parsed = value === 'true';
      shown = parsed ? 'yes' : 'no';
    } else if (field === 'capacity') {
      if (!/^\d{1,4}$/.test(value.trim())) {
        setError('Capacity must be a whole number, 0 or more.');
        return;
      }
      parsed = Number(value);
    } else {
      const read = parseValue(value);
      if ('error' in read) {
        setError(read.error);
        return;
      }
      parsed = read.value;
      shown = parsed === null ? '(removed)' : showValue(parsed);
    }
    setError(null);
    const name = fieldsFor(target).find((f) => f.field === field)?.label ?? field;
    const label = `${worker ? worker.friendlyName : 'Task'}: ${name} = ${shown}`;
    const others = drafts.filter((d) => d.target !== target || d.field !== field);
    editDrafts([...others, { target, field, value: parsed, label }]);
  };

  const suggest = async (): Promise<void> => {
    setIdeas({ kind: 'loading' });
    try {
      setIdeas({ kind: 'done', data: await api.suggest(report.task.sid) });
    } catch (e) {
      setIdeas({
        kind: 'error',
        message: e instanceof ApiError ? e.message : 'Could not look for fixes.',
      });
    }
  };

  const run = async (list: Draft[]): Promise<void> => {
    const id = ++request.current;
    setState({ kind: 'loading' });
    try {
      const result = await api.whatIf(report.task.sid, toChanges(list));
      if (id === request.current) setState({ kind: 'done', result });
    } catch (e) {
      if (id === request.current)
        setState({
          kind: 'error',
          message: e instanceof ApiError ? e.message : 'Could not try these changes.',
        });
    }
  };

  if (report.task.assignmentStatus !== 'pending' && report.task.assignmentStatus !== 'reserved')
    return null;

  return (
    <Box data-testid="what-if">
      <Heading as="h3" variant="heading40">
        What if…
      </Heading>
      <Text as="p">
        Try changes to a worker or the task and see whether it would route. Nothing is saved.
      </Text>
      <Box marginTop="space40">
        <Button
          variant="secondary"
          onClick={() => void suggest()}
          loading={ideas.kind === 'loading'}
        >
          Suggest fixes
        </Button>
        <Box marginTop="space40" aria-live="polite">
          {ideas.kind === 'error' && (
            <Alert variant="error">
              <Text as="p">{ideas.message}</Text>
            </Alert>
          )}
          {ideas.kind === 'done' && ideas.data.note && <Text as="p">{ideas.data.note}</Text>}
          {ideas.kind === 'done' && ideas.data.fixes.length > 0 && (
            <Box data-testid="fixes">
              <Text as="p">Any one of these would let a worker take the task:</Text>
              <Box as="ul" margin="space0" padding="space0" style={{ listStyle: 'none' }}>
                {ideas.data.fixes.map((fix) => {
                  const list = fixToDrafts(fix, report);
                  const text = fixText(list, fix.workerName);
                  return (
                    <Box
                      as="li"
                      key={fix.workerSid}
                      display="flex"
                      columnGap="space40"
                      marginTop="space20"
                    >
                      <Text as="span">{text}</Text>
                      <Button
                        variant="link"
                        size="reset"
                        aria-label={`Try ${text}`}
                        onClick={() => {
                          editDrafts(list);
                          void run(list);
                        }}
                      >
                        Try it
                      </Button>
                    </Box>
                  );
                })}
              </Box>
              {ideas.data.fixes.some((f) => f.change.attributes) && (
                <HelpText>Only add skills or languages the worker really has.</HelpText>
              )}
            </Box>
          )}
        </Box>
      </Box>
      <Box
        as="form"
        display="flex"
        flexWrap="wrap"
        alignItems="flex-end"
        columnGap="space40"
        rowGap="space30"
        marginTop="space40"
        onSubmit={(e: React.FormEvent) => {
          e.preventDefault();
          add();
        }}
      >
        <Box>
          <Label htmlFor="whatif-target">Change</Label>
          <Select
            id="whatif-target"
            value={target}
            onChange={(e) => {
              const t = e.target.value;
              const fields = fieldsFor(t);
              // Keep the field when both have it, to compare the same change on two workers.
              choose(t, (fields.find((f) => f.field === field) ?? fields[0])?.field ?? '');
            }}
          >
            {[
              <Option key="task" value="task">
                The task
              </Option>,
              ...workers.map((w) => (
                <Option key={w.sid} value={w.sid}>
                  {w.friendlyName}
                </Option>
              )),
            ]}
          </Select>
        </Box>
        <Box>
          <Label htmlFor="whatif-field">What</Label>
          <Select
            id="whatif-field"
            value={field}
            onChange={(e) => choose(target, e.target.value as Draft['field'])}
          >
            {fieldsFor(target).map((f) => (
              <Option key={f.field} value={f.field}>
                {f.label}
              </Option>
            ))}
          </Select>
        </Box>
        <Box flexGrow={1} style={{ minWidth: 220 }}>
          <Label htmlFor="whatif-value">New value</Label>
          {field === 'activity' || field === 'channel' ? (
            <Select id="whatif-value" value={value} onChange={(e) => setValue(e.target.value)}>
              {field === 'activity'
                ? activities.map((a) => (
                    <Option key={a.sid} value={a.sid}>
                      {a.friendlyName}
                    </Option>
                  ))
                : [
                    <Option key="yes" value="true">
                      Yes
                    </Option>,
                    <Option key="no" value="false">
                      No
                    </Option>,
                  ]}
            </Select>
          ) : (
            <Input
              id="whatif-value"
              type="text"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              hasError={error !== null}
              autoComplete="off"
              spellCheck={false}
            />
          )}
        </Box>
        <Button variant="secondary" type="submit" disabled={!field}>
          Add change
        </Button>
      </Box>
      {field.startsWith('attr:') && !error && (
        <HelpText>Write lists like ["billing", "sales"]. Leave empty to remove it.</HelpText>
      )}
      {error && <HelpText variant="error">{error}</HelpText>}

      {drafts.length > 0 && (
        <Box marginTop="space50">
          <Box as="ul" margin="space0" padding="space0" style={{ listStyle: 'none' }}>
            {drafts.map((d) => (
              <Box
                as="li"
                key={`${d.target} ${d.field}`}
                display="flex"
                columnGap="space40"
                marginBottom="space20"
              >
                <Text as="span">{d.label}</Text>
                <Button
                  variant="link"
                  size="reset"
                  aria-label={`Remove ${d.label}`}
                  onClick={() => editDrafts(drafts.filter((x) => x !== d))}
                >
                  Remove
                </Button>
              </Box>
            ))}
          </Box>
          <Box marginTop="space40">
            <Button
              variant="primary"
              onClick={() => void run(drafts)}
              loading={state.kind === 'loading'}
            >
              Try {drafts.length === 1 ? 'this change' : 'these changes'}
            </Button>
          </Box>
        </Box>
      )}

      <Box marginTop="space50" aria-live="polite">
        {state.kind === 'error' && (
          <Alert variant="error">
            <Text as="p">{state.message}</Text>
          </Alert>
        )}
        {state.kind === 'done' && <Result result={state.result} />}
      </Box>
    </Box>
  );
};

const Result: React.FC<{ result: WhatIfResponse }> = ({ result: { before, after, notes } }) => {
  const rows = differences(before, after);
  const works = after.verdict.eligibleWorkers > 0;
  return (
    <Box display="flex" flexDirection="column" rowGap="space40" data-testid="what-if-result">
      <Alert variant={works ? 'neutral' : 'warning'}>
        <Text as="p" fontWeight="fontWeightSemibold">
          {works ? 'With these changes the task could route.' : 'The task would still be stuck.'}
        </Text>
        <Text as="p">{after.verdict.summary}</Text>
      </Alert>
      {rows.length === 0 ? (
        <Text as="p">These changes make no difference to any worker for the task's step.</Text>
      ) : (
        <Box overflowX="auto">
          <Table aria-label="Workers whose answer changes">
            <THead>
              <Tr>
                <Th>Worker</Th>
                <Th>Now</Th>
                <Th>With the changes</Th>
              </Tr>
            </THead>
            <TBody>
              {rows.map((d) => (
                <Tr key={d.worker.sid}>
                  <Td>{d.worker.friendlyName}</Td>
                  <Td>{answer(d.before)}</Td>
                  <Td>
                    <span aria-hidden="true">{d.after?.eligible ? '✅ ' : '❌ '}</span>
                    {answer(d.after)}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </Box>
      )}
      {after.warnings
        .filter((w) => !before.warnings.includes(w))
        .concat(notes)
        .map((n) => (
          <Text as="p" key={n} color="colorTextWeak" fontSize="fontSize20">
            {n}
          </Text>
        ))}
    </Box>
  );
};
