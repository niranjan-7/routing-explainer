import type { OverviewTask, StuckCause } from './types';

/** In the order the overview shows them: what a supervisor can act on first. */
export const CAUSES: { cause: StuckCause; title: string; hint: string }[] = [
  {
    cause: 'no_step',
    title: 'No routing step left',
    hint: 'The task is past every step, or its workflow has a problem. Check Workflow health.',
  },
  {
    cause: 'no_match',
    title: 'No worker matches',
    hint: 'Nobody has the skills or attributes these steps ask for.',
  },
  {
    cause: 'nobody_available',
    title: 'Matching workers are not available',
    hint: 'The right workers exist, but all are in an unavailable activity such as Offline.',
  },
  {
    cause: 'channel_off',
    title: 'Matching workers do not accept this channel',
    hint: 'Turn the channel on for one of the available workers.',
  },
  {
    cause: 'at_capacity',
    title: 'Matching workers are busy',
    hint: 'Available workers have no room on this channel. Tasks move when they finish one.',
  },
  {
    cause: 'not_checked',
    title: 'Not checked',
    hint: 'There are too many workers to check here. Explain a task to see its answer.',
  },
  {
    cause: 'can_route',
    title: 'A worker can take it',
    hint: 'These should be offered soon, or are behind older tasks in the queue.',
  },
  {
    cause: 'being_offered',
    title: 'Being offered now',
    hint: 'Waiting for a worker to answer.',
  },
];

export interface QueueGroup {
  queueName: string;
  tasks: OverviewTask[];
}
export interface CauseGroup {
  cause: StuckCause;
  title: string;
  hint: string;
  count: number;
  queues: QueueGroup[];
}

/** Tasks by cause, then by queue with the largest queue first. Keeps the oldest task first. */
export function groupByCause(tasks: OverviewTask[]): CauseGroup[] {
  return CAUSES.flatMap(({ cause, title, hint }) => {
    const mine = tasks.filter((t) => t.cause === cause);
    if (mine.length === 0) return [];
    const queues = new Map<string, OverviewTask[]>();
    for (const t of mine) {
      const name = t.queueName ?? 'No queue';
      queues.set(name, [...(queues.get(name) ?? []), t]);
    }
    return [
      {
        cause,
        title,
        hint,
        count: mine.length,
        queues: [...queues]
          .map(([queueName, list]) => ({ queueName, tasks: list }))
          .sort((a, b) => b.tasks.length - a.tasks.length),
      },
    ];
  });
}
