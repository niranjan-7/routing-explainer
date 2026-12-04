/**
 * RoutingData for the five seeded demo tasks, derived from the SAME plan the seed script uses
 * (scripts/lib/demo-plan.ts). This mimics what fetchRoutingData would read from a freshly
 * seeded workspace: fillers have been accepted (ann, ben and dev each hold one chat task).
 */
import {
  BACKLOG,
  buildWorkflowConfiguration,
  QUEUES,
  SCENARIOS,
  WORKERS,
  type QueueKey,
  type ScenarioKey,
} from '../../scripts/lib/demo-plan';
import type { RoutingData } from '../src/data';
import { selectChannelCandidates } from '../src/report';

export const queueSid = (k: QueueKey) => `TQ_${k}`;
export const workerSid = (name: string) => `WK_${name}`;
export const ACTIVITIES = [
  { sid: 'WA_off', friendlyName: 'Offline', available: false },
  { sid: 'WA_un', friendlyName: 'Unavailable', available: false },
  { sid: 'WA_av', friendlyName: 'Available', available: true },
];
const activityFor = (name: 'Available' | 'Offline') =>
  ACTIVITIES.find((a) => a.friendlyName === name)!;

/** Chat tasks the accepted fillers hold, by worker. */
const FILLER_HOLDERS = new Set(['ann', 'ben', 'dev']);

const T0 = Date.parse('2026-12-04T10:00:00Z');
const created = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

/** Which queue TaskRouter says each scenario task is in. */
const ACTUAL_QUEUE: Record<ScenarioKey, QueueKey> = {
  noSkillMatch: 'billing',
  allOffline: 'general', // French step is skipped
  chatCapacityFull: 'general',
  wrongChannel: 'general',
  backlog: 'vip',
};
/** Creation order of the scenario tasks (after fillers and backlog). */
const CREATED_AT: Record<ScenarioKey, string> = {
  noSkillMatch: created(10),
  allOffline: created(11),
  chatCapacityFull: created(12),
  wrongChannel: created(13),
  backlog: created(14),
};

export interface Overrides {
  ageSeconds?: number;
  queue?: QueueKey | null;
  status?: string;
}

export function dataFor(key: ScenarioKey, o: Overrides = {}): RoutingData {
  const s = SCENARIOS.find((x) => x.key === key)!;
  const queues = Object.fromEntries(
    (Object.keys(QUEUES) as QueueKey[]).map((k) => [k, queueSid(k)]),
  ) as Record<QueueKey, string>;
  const actual = o.queue === undefined ? ACTUAL_QUEUE[key] : o.queue;

  // Pending tasks per queue, in creation order.
  const pendingIn = (q: QueueKey) => {
    const mine = SCENARIOS.filter((x) => ACTUAL_QUEUE[x.key] === q).map((x) => ({
      sid: `WT_${x.key}`,
      priority: 0,
      dateCreated: CREATED_AT[x.key],
    }));
    const backlog =
      q === 'vip'
        ? BACKLOG.map((b, i) => ({ sid: `WT_${b.key}`, priority: 0, dateCreated: created(5 + i) }))
        : [];
    return [...backlog, ...mine];
  };

  const partial: Omit<RoutingData, 'workerChannels'> = {
    task: {
      sid: `WT_${key}`,
      attributes: s.attributes,
      assignmentStatus: o.status ?? 'pending',
      channel: s.channel,
      ageSeconds: o.ageSeconds ?? 300,
      priority: 0,
      dateCreated: CREATED_AT[key],
      queueSid: actual === null ? null : queueSid(actual),
      queueName: actual === null ? null : QUEUES[actual].friendlyName,
    },
    workflow: {
      sid: 'WW1',
      friendlyName: 'Demo routing',
      configuration: JSON.parse(JSON.stringify(buildWorkflowConfiguration(queues))),
    },
    queues: (Object.keys(QUEUES) as QueueKey[]).map((k) => ({
      sid: queueSid(k),
      friendlyName: QUEUES[k].friendlyName,
      targetWorkers: QUEUES[k].targetWorkers,
      maxReservedWorkers: 1,
      taskOrder: 'FIFO' as const,
    })),
    activities: ACTIVITIES,
    workers: WORKERS.map((w) => ({
      sid: workerSid(w.name),
      friendlyName: w.name,
      activitySid: activityFor(w.activity).sid,
      activityName: w.activity,
      // `email` is never referenced by an expression: it must not leave the Function.
      attributes: {
        skills: w.skills,
        languages: w.languages,
        level: w.level,
        email: `${w.name}@example.test`,
      },
    })),
    pendingTasks: actual === null ? [] : pendingIn(actual),
  };

  // Mimic the fetch layer: look up the task channel only for the candidates.
  const workerChannels: RoutingData['workerChannels'] = {};
  for (const sid of selectChannelCandidates(partial)) {
    const w = WORKERS.find((x) => workerSid(x.name) === sid)!;
    const cfg = w.channels[s.channel] ?? { capacity: 1, available: true };
    workerChannels[sid] = {
      configured: cfg.capacity,
      available: cfg.available,
      assigned: s.channel === 'chat' && FILLER_HOLDERS.has(w.name) ? 1 : 0,
    };
  }
  return { ...partial, workerChannels };
}
