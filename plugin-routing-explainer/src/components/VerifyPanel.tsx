import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Badge } from '@twilio-paste/core/badge';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Checkbox } from '@twilio-paste/core/checkbox';
import { Heading } from '@twilio-paste/core/heading';
import { Spinner } from '@twilio-paste/core/spinner';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import { OUTCOME_LABEL } from '../format';
import type { VerifyCheck, VerifyReport } from '../types';
import { Code } from './Code';

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; result: VerifyReport };

const names = (ws: { friendlyName: string }[]) => ws.map((w) => w.friendlyName).join(', ');

const CheckRow: React.FC<{ check: VerifyCheck }> = ({ check }) => (
  <Box marginBottom="space40" data-testid="verify-problem">
    <Box display="flex" columnGap="space30" alignItems="center" flexWrap="wrap">
      <Text as="span" fontWeight="fontWeightSemibold">
        {check.label}
      </Text>
      <Badge
        as="span"
        variant={
          check.outcome === 'agree'
            ? 'success'
            : check.outcome === 'not_verifiable'
              ? 'neutral'
              : 'error'
        }
      >
        {OUTCOME_LABEL[check.outcome]}
      </Badge>
    </Box>
    {check.expression && <Code>{check.expression}</Code>}
    {check.detail && <Text as="p">{check.detail}</Text>}
    {check.onlyOurs.length > 0 && (
      <Text as="p">Only our evaluator selected: {names(check.onlyOurs)}</Text>
    )}
    {check.onlyTwilio.length > 0 && (
      <Text as="p">Only TaskRouter selected: {names(check.onlyTwilio)}</Text>
    )}
  </Box>
);

/** Cross-checks our evaluator against TaskRouter's own evaluation (SPEC 5.3). */
export const VerifyPanel: React.FC<{ api: Api; taskSid: string }> = ({ api, taskSid }) => {
  const [state, setState] = React.useState<State>({ kind: 'idle' });
  const [probes, setProbes] = React.useState(false);
  const request = React.useRef(0);

  React.useEffect(() => {
    request.current++; // a different task invalidates any answer still on its way
    setState({ kind: 'idle' });
  }, [taskSid]);

  const run = async () => {
    const id = ++request.current;
    setState({ kind: 'loading' });
    try {
      const result = await api.verify(taskSid, probes);
      if (id === request.current) setState({ kind: 'done', result });
    } catch (e) {
      if (id === request.current) {
        setState({
          kind: 'error',
          message: e instanceof ApiError ? e.message : 'Verification failed. Try again.',
        });
      }
    }
  };

  const result = state.kind === 'done' ? state.result : null;
  const problems = result
    ? result.checks.filter((c) => c.outcome !== 'agree' && c.outcome !== 'not_verifiable')
    : [];
  const unverified = result ? result.checks.filter((c) => c.outcome === 'not_verifiable') : [];
  const probeFindings = result?.probes?.filter((p) => p.outcome !== 'agree') ?? [];

  return (
    <Box>
      <Heading as="h3" variant="heading40">
        Check against TaskRouter
      </Heading>
      <Text as="p">
        Asks TaskRouter itself which workers match each expression and compares that with this
        page's answer.
      </Text>
      <Box
        display="flex"
        columnGap="space50"
        alignItems="center"
        flexWrap="wrap"
        marginBottom="space30"
      >
        <Button variant="secondary" onClick={run} loading={state.kind === 'loading'}>
          Verify
        </Button>
        <Checkbox id="verify-probes" checked={probes} onChange={(e) => setProbes(e.target.checked)}>
          Also test behaviours the docs leave open (advanced)
        </Checkbox>
      </Box>
      {state.kind === 'loading' && (
        <Box display="flex" columnGap="space30" alignItems="center">
          <Spinner decorative={false} title="Verifying" />
          <Text as="span">Asking TaskRouter…</Text>
        </Box>
      )}
      {state.kind === 'error' && (
        <Alert variant="error">
          <Text as="p">{state.message}</Text>
        </Alert>
      )}
      {result && result.agrees && (
        <Box data-testid="verify-agree">
          <Badge as="span" variant="success">
            ✅ Evaluator agrees with TaskRouter
          </Badge>
          <Text as="p">
            {result.summary}{' '}
            {unverified.length > 0 &&
              'Could not verify: ' + unverified.map((c) => c.label).join('; ') + '.'}
          </Text>
        </Box>
      )}
      {result && !result.agrees && (
        <Alert variant="error">
          <Text as="p" fontWeight="fontWeightSemibold">
            ❌ {result.summary}
          </Text>
          <Text as="p">
            Treat the explanation above with caution and tell the plugin maintainers: the evaluator
            is wrong, not TaskRouter.
          </Text>
        </Alert>
      )}
      {problems.map((c, i) => (
        <CheckRow key={i} check={c} />
      ))}
      {result?.probes && (
        <Box marginTop="space40" data-testid="verify-probes">
          <Text as="p" fontWeight="fontWeightSemibold">
            Behaviours the docs leave open:{' '}
            {probeFindings.length === 0 ? 'all match TaskRouter' : `${probeFindings.length} differ`}
          </Text>
          {probeFindings.map((c, i) => (
            <CheckRow key={i} check={c} />
          ))}
        </Box>
      )}
    </Box>
  );
};
