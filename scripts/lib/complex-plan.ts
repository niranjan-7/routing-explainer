/**
 * A second, harder workflow in the SAME demo workspace: timed escalation, sticky agent, nested
 * attributes, unconditional skip_if and a reservation nobody answers. Pure data, like demo-plan.ts.
 *
 * Its workers share no skill or `fr` language with demo-plan's workers, so the two workflows
 * cannot take each other's tasks.
 */
import type { ChannelKey, DemoWorker, WorkflowConfiguration } from './demo-plan';

export type ComplexQueueKey = 'claimsSenior' | 'claimsAll' | 'fraud';
export type ComplexScenarioKey =
  'escalation' | 'stickyAgent' | 'regional' | 'missedReservation' | 'looseTypes';

export interface ComplexWorker extends Omit<DemoWorker, 'activity'> {
  activity: 'Available' | 'Unavailable' | 'Offline';
  licenses: string[];
}

export const COMPLEX_WORKERS: ComplexWorker[] = [
  {
    name: 'gus',
    skills: ['claims'],
    languages: ['en'],
    level: 5,
    licenses: ['NY', 'TX'],
    activity: 'Unavailable',
    channels: {},
  },
  {
    name: 'hal',
    skills: ['claims'],
    languages: ['en', 'de'],
    level: 2,
    licenses: ['CA'],
    activity: 'Offline',
    channels: {},
  },
  {
    name: 'ivy',
    skills: ['claims', 'fraud'],
    languages: ['en'],
    level: 3,
    licenses: ['CA'],
    activity: 'Available',
    channels: {},
  },
  {
    name: 'jon',
    skills: ['claims'],
    languages: ['en'],
    level: 4,
    licenses: ['NY'],
    activity: 'Available',
    channels: {},
  },
];

export const COMPLEX_QUEUES: Record<
  ComplexQueueKey,
  { friendlyName: string; targetWorkers: string }
> = {
  claimsSenior: {
    friendlyName: 'Claims Senior',
    targetWorkers: 'skills HAS "claims" AND level >= 4',
  },
  claimsAll: { friendlyName: 'Claims All', targetWorkers: 'skills HAS "claims"' },
  fraud: { friendlyName: 'Fraud', targetWorkers: 'skills HAS "fraud" AND licenses HAS "CA"' },
};

/** Seconds a worker has to answer before TaskRouter times the reservation out. */
export const RESERVATION_TIMEOUT_SECONDS = 30;
/** The escalation scenario moves on after each of its first two steps. */
export const ESCALATION_STEP_SECONDS = 60;
const DAY = 86_400;

export function buildComplexConfiguration(
  q: Record<ComplexQueueKey, string>,
): WorkflowConfiguration {
  return {
    task_routing: {
      filters: [
        {
          filter_friendly_name: 'High value claim',
          expression: 'department == "claims" AND (amount >= 10000 OR customer.tier == "platinum")',
          targets: [
            {
              queue: q.claimsSenior,
              expression: 'task.state IN worker.licenses AND worker.level >= task.min_level',
              timeout: ESCALATION_STEP_SECONDS,
            },
            {
              queue: q.claimsSenior,
              expression: 'worker.level >= task.min_level',
              timeout: ESCALATION_STEP_SECONDS,
            },
            { queue: q.claimsAll, expression: 'task.language IN worker.languages', timeout: DAY },
          ],
        },
        {
          filter_friendly_name: 'Callback to same agent',
          expression: 'department == "claims" AND is_callback == true',
          targets: [
            {
              queue: q.claimsSenior,
              expression: 'worker.friendly_name == task.preferred_agent',
              timeout: 3600,
            },
            { queue: q.claimsAll, timeout: DAY },
          ],
        },
        {
          filter_friendly_name: 'Regional claim',
          expression:
            'department == "claims" AND (region IN ["apac", "emea"] OR customer.tier == "silver")',
          targets: [
            { queue: q.claimsSenior, skip_if: '1 == 1', timeout: 3600 },
            { queue: q.claimsAll, expression: 'task.language IN worker.languages', timeout: DAY },
          ],
        },
        {
          filter_friendly_name: 'Urgent fraud',
          expression: 'department == "fraud" AND tags HAS "urgent"',
          targets: [{ queue: q.fraud, timeout: DAY }],
        },
        {
          // Rules the docs leave open or get wrong, in a real filter and a real target expression:
          // != on a missing attribute, numeric text vs number, case-blind CONTAINS, HAS on a scalar.
          filter_friendly_name: 'Loose types',
          expression:
            'department == "returns" AND status != "closed" AND amount == "50" AND note CONTAINS "REFUND" AND amount HAS 50',
          targets: [
            {
              queue: q.claimsAll,
              expression: 'worker.level >= task.min_level AND worker.nickname != "x"',
              timeout: DAY,
            },
          ],
        },
      ],
      default_filter: { queue: q.claimsSenior },
    },
  };
}

export interface ComplexTask {
  key: string;
  channel: ChannelKey;
  attributes: Record<string, unknown>;
}

/** Accepted by jon (the only Available senior), so he is at 1/1 chat. */
export const COMPLEX_FILLER: ComplexTask = {
  key: 'filler_claims',
  channel: 'chat',
  attributes: { department: 'claims', demo_role: 'filler' },
};

/** What the report must say about a scenario once it has settled. */
export interface Expected {
  filter: string;
  /** 1-based routing step. */
  step: number;
  queue: string;
  /** Reason codes for the workers that matter; anything not listed must fail an expression. */
  near: Record<string, 'activity_unavailable' | 'no_capacity'>;
}

export const COMPLEX_SCENARIOS: (ComplexTask & {
  key: ComplexScenarioKey;
  expected: Expected;
})[] = [
  {
    key: 'escalation',
    channel: 'chat',
    attributes: {
      department: 'claims',
      amount: 25000,
      state: 'CA',
      min_level: 4,
      language: 'de',
      customer: { tier: 'platinum' },
    },
    expected: {
      filter: 'High value claim',
      step: 3,
      queue: 'Claims All',
      near: { hal: 'activity_unavailable' },
    },
  },
  {
    key: 'stickyAgent',
    channel: 'chat',
    attributes: {
      department: 'claims',
      amount: 100,
      is_callback: true,
      preferred_agent: 'gus',
      customer: { tier: 'basic' },
    },
    expected: {
      filter: 'Callback to same agent',
      step: 1,
      queue: 'Claims Senior',
      near: { gus: 'activity_unavailable' },
    },
  },
  {
    key: 'regional',
    channel: 'chat',
    attributes: {
      department: 'claims',
      amount: 5000,
      region: 'apac',
      language: 'ja',
      customer: { tier: 'gold' },
    },
    expected: { filter: 'Regional claim', step: 2, queue: 'Claims All', near: {} },
  },
  {
    // ivy is reserved, nobody answers, and TaskRouter takes her out of the available pool.
    key: 'missedReservation',
    channel: 'chat',
    attributes: { department: 'fraud', tags: ['urgent', 'card'], state: 'CA' },
    expected: {
      filter: 'Urgent fraud',
      step: 1,
      queue: 'Fraud',
      near: { ivy: 'activity_unavailable' },
    },
  },
  {
    // No `status`; `min_level` is text. If TaskRouter read any clause differently, the task would
    // land in the default queue (Claims Senior) instead of Claims All.
    key: 'looseTypes',
    channel: 'chat',
    attributes: { department: 'returns', amount: 50, note: 'refund please', min_level: '4' },
    expected: {
      filter: 'Loose types',
      step: 1,
      queue: 'Claims All',
      near: { gus: 'activity_unavailable', jon: 'no_capacity' },
    },
  },
];
