import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Heading } from '@twilio-paste/core/heading';
import { Label } from '@twilio-paste/core/label';
import { Option, Select } from '@twilio-paste/core/select';
import { Spinner } from '@twilio-paste/core/spinner';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import type { TryPastResponse, TryWorkflowResponse, WorkflowsResponse } from '../types';
import { readConfig, type WorkflowConfig } from '../workflow';
import { PastResult } from './PastResult';
import { TryResult } from './TryResult';
import { WorkflowEditor } from './WorkflowEditor';

type Saved =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; data: WorkflowsResponse };

type Trial =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; result: TryWorkflowResponse }
  | { kind: 'past'; result: TryPastResponse };

/** Days back; 0 is the tasks waiting now. TaskRouter keeps 30 days of events. */
const PERIODS = [
  { days: 0, label: 'Tasks waiting now' },
  { days: 1, label: 'Tasks from the last 24 hours' },
  { days: 7, label: 'Tasks from the last 7 days' },
  { days: 29, label: 'Tasks from the last 29 days' },
];

/** Edit a copy of a workflow and see where waiting or past tasks would go. Saves nothing. */
export const TryWorkflow: React.FC<{
  api: Api;
  active: boolean;
  onExplain: (sid: string) => void;
}> = ({ api, active, onExplain }) => {
  const [days, setDays] = React.useState(0);
  const [saved, setSaved] = React.useState<Saved>({ kind: 'idle' });
  const [sid, setSid] = React.useState('');
  const [config, setConfig] = React.useState<WorkflowConfig | null>(null);
  const [trial, setTrial] = React.useState<Trial>({ kind: 'idle' });
  const [copied, setCopied] = React.useState<'no' | 'yes' | 'failed'>('no');
  const request = React.useRef(0);

  const load = React.useCallback(async () => {
    setSaved({ kind: 'loading' });
    try {
      setSaved({ kind: 'done', data: await api.workflows() });
    } catch (e) {
      setSaved({
        kind: 'error',
        message: e instanceof ApiError ? e.message : 'Could not read the workflows.',
      });
    }
  }, [api]);

  React.useEffect(() => {
    if (active && saved.kind === 'idle') void load();
  }, [active, saved.kind, load]);

  const edit = (next: WorkflowConfig | null): void => {
    request.current++; // an answer still on its way is about the old version
    setConfig(next);
    setTrial({ kind: 'idle' });
    setCopied('no');
  };

  const data = saved.kind === 'done' ? saved.data : null;
  const workflow = data?.workflows.find((w) => w.sid === sid);
  const original = React.useMemo(
    () => (workflow ? readConfig(workflow.configuration) : null),
    [workflow],
  );
  const changed = config !== null && JSON.stringify(config) !== JSON.stringify(original);

  const choose = (next: string): void => {
    setSid(next);
    const w = data?.workflows.find((x) => x.sid === next);
    edit(w ? readConfig(w.configuration) : null);
  };

  const run = async (): Promise<void> => {
    if (!config) return;
    const id = ++request.current;
    setTrial({ kind: 'loading' });
    try {
      const text = JSON.stringify(config);
      const next: Trial = days
        ? { kind: 'past', result: await api.tryPast(sid, text, days) }
        : { kind: 'done', result: await api.tryWorkflow(sid, text) };
      if (id === request.current) setTrial(next);
    } catch (e) {
      if (id === request.current)
        setTrial({
          kind: 'error',
          message: e instanceof ApiError ? e.message : 'Could not try this change.',
        });
    }
  };

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  };

  return (
    <Box display="flex" flexDirection="column" rowGap="space60">
      <Text as="p">
        Edit a copy of a workflow and see where its tasks would go. Nothing is saved in Twilio.
      </Text>
      {saved.kind === 'loading' && (
        <Box display="flex" columnGap="space30" alignItems="center">
          <Spinner decorative={false} title="Reading workflows" />
          <Text as="span">Reading the workflows…</Text>
        </Box>
      )}
      {saved.kind === 'error' && (
        <Alert variant="error">
          <Text as="p">{saved.message}</Text>
          <Button variant="secondary" size="small" onClick={load}>
            Try again
          </Button>
        </Alert>
      )}
      {data && (
        <Box style={{ maxWidth: 480 }}>
          <Label htmlFor="try-workflow">Workflow</Label>
          <Select id="try-workflow" value={sid} onChange={(e) => choose(e.target.value)}>
            <Option value="">Choose a workflow</Option>
            {
              data.workflows.map((w) => (
                <Option key={w.sid} value={w.sid}>
                  {w.friendlyName}
                </Option>
              )) as unknown as React.ReactElement
            }
          </Select>
        </Box>
      )}
      {workflow && !config && (
        <Alert variant="error">
          <Text as="p">This workflow is not in a form that can be edited here.</Text>
        </Alert>
      )}
      {data && config && original && (
        <>
          <WorkflowEditor
            key={sid}
            config={config}
            original={original}
            queues={data.queues}
            onChange={edit}
          />
          <Box style={{ maxWidth: 480 }}>
            <Label htmlFor="try-period">Compare with</Label>
            <Select
              id="try-period"
              value={String(days)}
              onChange={(e) => {
                request.current++; // an answer still on its way is about the other tasks
                setDays(Number(e.target.value));
                setTrial({ kind: 'idle' });
              }}
            >
              {
                PERIODS.map((p) => (
                  <Option key={p.days} value={String(p.days)}>
                    {p.label}
                  </Option>
                )) as unknown as React.ReactElement
              }
            </Select>
          </Box>
          <Box display="flex" alignItems="center" columnGap="space40">
            <Button
              variant="primary"
              onClick={run}
              disabled={!changed || trial.kind === 'loading'}
              loading={trial.kind === 'loading'}
            >
              Try it
            </Button>
            <Button variant="secondary" onClick={() => edit(original)} disabled={!changed}>
              Undo all edits
            </Button>
            <Button variant="link" onClick={copy} disabled={!changed}>
              Copy as JSON
            </Button>
            <Text as="span" color="colorTextWeak" aria-live="polite">
              {!changed && 'Change something above first.'}
              {copied === 'yes' && 'Copied. Paste it into the workflow in the Twilio Console.'}
              {copied === 'failed' && 'Your browser did not allow copying.'}
            </Text>
          </Box>
          {trial.kind === 'error' && (
            <Alert variant="error">
              <Text as="p">{trial.message}</Text>
            </Alert>
          )}
          {(trial.kind === 'done' || trial.kind === 'past') && (
            <Box as="section" data-testid="try-result">
              <Heading as="h3" variant="heading40">
                What would change
              </Heading>
              {trial.kind === 'done' ? (
                <TryResult result={trial.result} />
              ) : (
                <PastResult result={trial.result} onExplain={onExplain} />
              )}
            </Box>
          )}
        </>
      )}
    </Box>
  );
};
