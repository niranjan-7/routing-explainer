import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Badge } from '@twilio-paste/core/badge';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Heading } from '@twilio-paste/core/heading';
import { Spinner } from '@twilio-paste/core/spinner';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import type { LintFinding, LintReport } from '../types';
import { Code } from './Code';

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; report: LintReport };

const BADGE = {
  error: { variant: 'error', label: 'Problem' },
  warning: { variant: 'warning', label: 'Warning' },
  info: { variant: 'neutral', label: 'Note' },
} as const;

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Findings grouped by workflow, with queues last. Keeps the server's order inside each group. */
function groups(findings: LintFinding[]): { key: string; title: string; items: LintFinding[] }[] {
  const map = new Map<string, { key: string; title: string; items: LintFinding[] }>();
  for (const f of findings.filter((x) => x.workflow).concat(findings.filter((x) => !x.workflow))) {
    const key = f.workflow?.sid ?? 'queues';
    const title = f.workflow ? `Workflow "${f.workflow.friendlyName}"` : 'Queues';
    const group = map.get(key) ?? { key, title, items: [] };
    group.items.push(f);
    map.set(key, group);
  }
  return [...map.values()];
}

/** Problems in the workflows and queues themselves. Loads the first time its tab is opened. */
export const WorkflowHealth: React.FC<{ api: Api; active: boolean }> = ({ api, active }) => {
  const [state, setState] = React.useState<State>({ kind: 'idle' });

  const load = React.useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'done', report: await api.lint() });
    } catch (e) {
      setState({
        kind: 'error',
        message: e instanceof ApiError ? e.message : 'Could not check the workflows.',
      });
    }
  }, [api]);

  React.useEffect(() => {
    if (active && state.kind === 'idle') void load();
  }, [active, state.kind, load]);

  return (
    <Box display="flex" flexDirection="column" rowGap="space50">
      <Box display="flex" alignItems="center" columnGap="space40">
        <Text as="p">Finds mistakes in your workflows and queues before a task gets stuck.</Text>
        <Button variant="link" size="reset" onClick={load} disabled={state.kind === 'loading'}>
          Check again
        </Button>
      </Box>

      {state.kind === 'loading' && (
        <Box display="flex" columnGap="space30" alignItems="center">
          <Spinner decorative={false} title="Checking workflows" />
          <Text as="span">Checking every workflow and queue…</Text>
        </Box>
      )}
      {state.kind === 'error' && (
        <Alert variant="error">
          <Text as="p">{state.message}</Text>
        </Alert>
      )}
      {state.kind === 'done' && (
        <Box display="flex" flexDirection="column" rowGap="space60" data-testid="lint-report">
          <Text as="p" color="colorTextWeak">
            Checked {count(state.report.workflowCount, 'workflow')},{' '}
            {count(state.report.queueCount, 'queue')}, {count(state.report.workerCount, 'worker')}{' '}
            and {count(state.report.taskSampleCount, 'current task')}.
          </Text>
          {state.report.findings.length === 0 && (
            <Alert variant="neutral">
              <Text as="p">No problems found.</Text>
            </Alert>
          )}
          {groups(state.report.findings).map((g) => (
            <Box key={g.key} as="section">
              <Heading as="h3" variant="heading40">
                {g.title}
              </Heading>
              <Box display="flex" flexDirection="column" rowGap="space40">
                {g.items.map((f, i) => (
                  <Finding key={i} finding={f} />
                ))}
              </Box>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
};

const Finding: React.FC<{ finding: LintFinding }> = ({ finding: f }) => (
  <Box
    display="flex"
    flexDirection="column"
    rowGap="space30"
    padding="space50"
    borderStyle="solid"
    borderWidth="borderWidth10"
    borderColor="colorBorderWeaker"
    borderRadius="borderRadius20"
    data-testid={`finding-${f.rule}`}
  >
    <Box display="flex" alignItems="center" columnGap="space30">
      <Badge as="span" variant={BADGE[f.severity].variant}>
        {f.certainty === 'possible' && f.severity !== 'info'
          ? `Possible ${BADGE[f.severity].label.toLowerCase()}`
          : BADGE[f.severity].label}
      </Badge>
      <Text as="span" fontWeight="fontWeightSemibold">
        {f.location}
      </Text>
    </Box>
    <Text as="p">{f.message}</Text>
    {f.expression && <Code>{f.expression}</Code>}
    {f.hint && (
      <Text as="p" color="colorTextWeak">
        {f.hint}
      </Text>
    )}
  </Box>
);
