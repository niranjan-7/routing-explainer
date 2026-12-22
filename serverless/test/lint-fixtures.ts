import type { LintData } from '../src/data';

export const ACTIVITY = 'WA' + 'a'.repeat(32);

const worker = (name: string, attributes: LintData['workers'][number]['attributes']) => ({
  sid: `WK_${name}`,
  friendlyName: name,
  activitySid: ACTIVITY,
  activityName: 'Available',
  attributes,
});
const queue = (sid: string, friendlyName: string, targetWorkers: string) => ({
  sid,
  friendlyName,
  targetWorkers,
  maxReservedWorkers: 1,
  taskOrder: 'FIFO' as const,
});

/** A healthy workspace with one workflow built from the given routing. */
export function workspace(task_routing: unknown, over: Partial<LintData> = {}): LintData {
  return {
    queues: [queue('WQ_support', 'Support', 'skills HAS "support"')],
    activities: [{ sid: ACTIVITY, friendlyName: 'Available', available: true }],
    workers: [
      worker('ann', { skills: ['support', 'billing'], level: 3, contact: { region: 'emea' } }),
      worker('ben', { skills: ['support'], level: 1, contact: { region: 'apac' } }),
    ],
    workflows: [
      { sid: 'WW1', friendlyName: 'Main', configuration: JSON.stringify({ task_routing }) },
    ],
    taskAttributes: [{ department: 'support', amount: 10, language: 'en' }],
    ...over,
  };
}

/** One of most kinds of problem at once, for the UI harness and view tests. */
export function brokenWorkspace(): LintData {
  const q = 'WQ_support';
  return workspace(
    {
      filters: [
        {
          filter_friendly_name: 'Support',
          expression: 'department == "support"',
          targets: [{ queue: q }, { queue: q, expression: 'worker.level >= 2', timeout: 60 }],
        },
        {
          filter_friendly_name: 'Large support orders',
          expression: 'department == "support" AND amount > 1000',
          targets: [{ queue: q, timeout: 60 }],
        },
        {
          filter_friendly_name: 'Two departments',
          expression: 'department == "sales" AND department == "billing"',
          targets: [{ queue: q, timeout: 60 }],
        },
        {
          filter_friendly_name: 'Billing',
          expression: 'departmnet == "billing"',
          targets: [
            { queue: 'WQ_sales', expression: 'worker.skils HAS "billing"', timeout: 60 },
            { queue: 'WQ_deleted', timeout: 60 },
          ],
        },
      ],
    },
    {
      queues: [
        queue(q, 'Support', 'skills HAS "support"'),
        queue('WQ_sales', 'Sales', 'skills HAS "biling"'),
      ],
    },
  );
}
