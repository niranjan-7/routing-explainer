import * as React from 'react';
import { Alert } from '@twilio-paste/core/alert';
import { Box } from '@twilio-paste/core/box';
import { Button } from '@twilio-paste/core/button';
import { Heading } from '@twilio-paste/core/heading';
import { Label } from '@twilio-paste/core/label';
import { Option, Select } from '@twilio-paste/core/select';
import { Spinner } from '@twilio-paste/core/spinner';
import { Table, TBody, Td, Th, THead, Tr } from '@twilio-paste/core/table';
import { Text } from '@twilio-paste/core/text';
import { ApiError, type Api } from '../api';
import { PAST_DAYS, periodText, skillText } from '../format';
import type { GapGroup, GapsResponse, SkillDemand } from '../types';

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; data: GapsResponse };

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What past tasks needed against the workers there are. Loads the first time its tab is opened. */
export const SkillGaps: React.FC<{
  api: Api;
  active: boolean;
  onExplain: (sid: string) => void;
}> = ({ api, active, onExplain }) => {
  const [days, setDays] = React.useState(7);
  const [state, setState] = React.useState<State>({ kind: 'idle' });
  const request = React.useRef(0);

  const load = React.useCallback(
    async (period: number) => {
      const id = ++request.current;
      setState({ kind: 'loading' });
      try {
        const data = await api.gaps(period);
        if (id === request.current) setState({ kind: 'done', data });
      } catch (e) {
        if (id === request.current)
          setState({
            kind: 'error',
            message: e instanceof ApiError ? e.message : 'Could not compare tasks and workers.',
          });
      }
    },
    [api],
  );

  React.useEffect(() => {
    if (active && state.kind === 'idle') void load(days);
  }, [active, state.kind, load, days]);

  return (
    <Box display="flex" flexDirection="column" rowGap="space60">
      <Text as="p">
        What your tasks needed, and how many workers can do it. Shows where one more trained person
        would help most.
      </Text>
      <Box display="flex" alignItems="flex-end" columnGap="space40">
        <Box style={{ width: 280 }}>
          <Label htmlFor="gaps-period">Tasks from</Label>
          <Select
            id="gaps-period"
            value={String(days)}
            onChange={(e) => {
              const next = Number(e.target.value);
              setDays(next);
              void load(next);
            }}
          >
            {
              PAST_DAYS.map((d) => (
                <Option key={d} value={String(d)}>
                  {periodText(d)}
                </Option>
              )) as unknown as React.ReactElement
            }
          </Select>
        </Box>
        <Button
          variant="secondary"
          onClick={() => void load(days)}
          disabled={state.kind === 'loading'}
        >
          Refresh
        </Button>
      </Box>
      {state.kind === 'loading' && (
        <Box display="flex" columnGap="space30" alignItems="center">
          <Spinner decorative={false} title="Comparing tasks and workers" />
          <Text as="span">Comparing tasks and workers…</Text>
        </Box>
      )}
      {state.kind === 'error' && (
        <Alert variant="error">
          <Text as="p">{state.message}</Text>
        </Alert>
      )}
      {state.kind === 'done' && <Result data={state.data} onExplain={onExplain} />}
    </Box>
  );
};

const Result: React.FC<{ data: GapsResponse; onExplain: (sid: string) => void }> = ({
  data: d,
  onExplain,
}) => (
  <Box display="flex" flexDirection="column" rowGap="space70" data-testid="gaps">
    <Box display="flex" flexDirection="column" rowGap="space40">
      <Text as="p" fontWeight="fontWeightSemibold">
        {d.tasks === 0
          ? `No tasks to compare from ${periodText(d.days)}.`
          : `Of ${count(d.tasks, 'task')} from ${periodText(d.days)}, ${d.reach.nobody} could be taken by nobody you have today, ${d.reach.one} by only one worker, and ${d.reach.two} by only two.`}
      </Text>
      {!d.complete && (
        <Alert variant="warning">
          <Text as="p">
            There were too many tasks to count them all. This is only part of them.
          </Text>
        </Alert>
      )}
      {d.leftOut > 0 && (
        <Text as="p" color="colorTextWeak">
          {count(d.leftOut, 'more task')} left out: the workflow was deleted or can’t be read.
        </Text>
      )}
    </Box>
    {d.skills.length > 0 && <Skills skills={d.skills} hidden={d.hiddenSkills} />}
    {d.groups.length > 0 && (
      <Groups groups={d.groups} hidden={d.hiddenGroups} onExplain={onExplain} />
    )}
    <Text as="p" color="colorTextWeak">
      This uses your workflows and your workers’ skills as they are now, and counts every worker,
      also those who are offline. Rules with OR leave a choice, so they are not in the skills list.
    </Text>
  </Box>
);

const Skills: React.FC<{ skills: SkillDemand[]; hidden: number }> = ({ skills, hidden }) => (
  <Box as="section">
    <Heading as="h3" variant="heading40">
      Skills, most needed per worker first
    </Heading>
    <Table aria-label="Skills">
      <THead>
        <Tr>
          <Th>Skill</Th>
          <Th>Tasks that asked for it</Th>
          <Th>Workers who have it</Th>
        </Tr>
      </THead>
      <TBody>
        {skills.map((s) => (
          <Tr key={`${skillText(s)} ${typeof s.value}`} data-testid="skill">
            <Td>{skillText(s)}</Td>
            <Td>{s.tasks}</Td>
            <Td>{s.workers === 0 ? 'Nobody' : s.workers}</Td>
          </Tr>
        ))}
      </TBody>
    </Table>
    {hidden > 0 && <Text as="p">{count(hidden, 'more skill')} not listed.</Text>}
  </Box>
);

const Groups: React.FC<{
  groups: GapGroup[];
  hidden: number;
  onExplain: (sid: string) => void;
}> = ({ groups, hidden, onExplain }) => (
  <Box as="section">
    <Heading as="h3" variant="heading40">
      Tasks that two workers or fewer can take
    </Heading>
    <Box overflowX="auto">
      <Table aria-label="Tasks that few workers can take">
        <THead>
          <Tr>
            <Th>Tasks</Th>
            <Th>Who can take them</Th>
            <Th>What they need</Th>
            <Th />
          </Tr>
        </THead>
        <TBody>
          {groups.map((g, i) => (
            <Tr key={i} data-testid={`gap-${i}`}>
              <Td>
                <Text as="p">{g.tasks}</Text>
                {g.canceled > 0 && (
                  <Text as="p" color="colorTextWeak">
                    {g.canceled} canceled before anyone took them
                  </Text>
                )}
              </Td>
              <Td>{g.workers.length === 0 ? 'Nobody' : g.workers.join(', ')}</Td>
              <Td>
                <Text as="p" fontWeight="fontWeightSemibold">
                  {g.workflowName}, {g.filterName ?? 'default filter'}
                </Text>
                {g.steps.length === 0 && <Text as="p">No filter takes these tasks.</Text>}
                {g.steps.map((s, n) => (
                  <Text as="p" key={n}>
                    {n + 1}. {s.queueName}: {s.rule ?? 'anyone'}
                  </Text>
                ))}
              </Td>
              <Td>
                <Button
                  variant="secondary"
                  size="small"
                  aria-label={`Explain ${g.exampleSid}, one of these tasks`}
                  onClick={() => onExplain(g.exampleSid)}
                >
                  See one
                </Button>
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </Box>
    {hidden > 0 && <Text as="p">{count(hidden, 'smaller group')} not listed.</Text>}
  </Box>
);
