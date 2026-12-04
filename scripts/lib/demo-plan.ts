/**
 * Pure description of the demo workspace: no Twilio calls here, so it can be unit-tested and
 * checked against the expression engine (see test/demo-plan.test.ts).
 *
 * Doc sources (https://www.twilio.com/docs/taskrouter/...):
 *  - workflow-configuration: filters/targets/default_filter shape; `timeout` is NOT allowed on
 *    default_filter; target expressions must use task./worker. prefixes.
 *  - worker-presence: `skip_if` with workers.available.
 *  - api/task-channel, api/worker: names and attribute values must not contain hyphens.
 */

export const DEMO_PREFIX = 'routing_explainer_demo_';

export type QueueKey = 'billing' | 'french' | 'general' | 'vip';
export type ChannelKey = 'chat' | 'sms' | 'voice';
export type ScenarioKey =
  'noSkillMatch' | 'allOffline' | 'chatCapacityFull' | 'wrongChannel' | 'backlog';

export interface DemoWorker {
  name: string;
  skills: string[];
  languages: string[];
  level: number;
  activity: 'Available' | 'Offline';
  /** Per-channel overrides; anything not listed is set to capacity 1, available. */
  channels: Partial<Record<ChannelKey, { capacity: number; available: boolean }>>;
}

export const WORKERS: DemoWorker[] = [
  {
    name: 'ann',
    skills: ['support', 'sales'],
    languages: ['en'],
    level: 2,
    activity: 'Available',
    channels: { sms: { capacity: 1, available: false } },
  },
  {
    name: 'ben',
    skills: ['support'],
    languages: ['en', 'es'],
    level: 3,
    activity: 'Available',
    channels: { sms: { capacity: 0, available: true } },
  },
  {
    name: 'cara',
    skills: ['sales'],
    languages: ['es'],
    level: 1,
    activity: 'Offline',
    channels: {},
  },
  {
    name: 'dev',
    skills: ['vip'],
    languages: ['en'],
    level: 5,
    activity: 'Available',
    channels: {},
  },
  {
    name: 'eli',
    skills: ['support'],
    languages: ['en'],
    level: 2,
    activity: 'Offline',
    channels: {},
  },
  {
    name: 'fay',
    skills: ['support'],
    languages: ['fr'],
    level: 4,
    activity: 'Offline',
    channels: {},
  },
];

export const QUEUES: Record<QueueKey, { friendlyName: string; targetWorkers: string }> = {
  billing: { friendlyName: 'Billing', targetWorkers: 'skills HAS "billing"' },
  french: { friendlyName: 'French', targetWorkers: 'languages HAS "fr"' },
  general: { friendlyName: 'General', targetWorkers: 'skills HAS "support"' },
  vip: { friendlyName: 'VIP', targetWorkers: 'skills HAS "vip"' },
};

export const TASK_CHANNELS: ChannelKey[] = ['chat', 'sms', 'voice'];

interface Target {
  queue: string;
  expression?: string;
  skip_if?: string;
  timeout?: number;
}
interface Filter {
  filter_friendly_name: string;
  expression: string;
  targets: Target[];
}
export interface WorkflowConfiguration {
  task_routing: { filters: Filter[]; default_filter: { queue: string } };
}

/** 3 filters with multi-step targets, timeouts and a skip_if, plus a default filter. */
export function buildWorkflowConfiguration(q: Record<QueueKey, string>): WorkflowConfiguration {
  return {
    task_routing: {
      filters: [
        {
          filter_friendly_name: 'Billing',
          expression: "required_skill == 'billing'",
          targets: [
            { queue: q.billing, expression: 'task.required_skill IN worker.skills', timeout: 3600 },
            { queue: q.general, expression: 'task.required_skill IN worker.skills', timeout: 7200 },
          ],
        },
        {
          filter_friendly_name: 'Language',
          expression: "language == 'fr' OR language == 'de'",
          targets: [
            {
              queue: q.french,
              expression: 'task.language IN worker.languages',
              skip_if: 'workers.available == 0',
              timeout: 1800,
            },
            { queue: q.general, expression: 'task.language IN worker.languages', timeout: 3600 },
          ],
        },
        {
          filter_friendly_name: 'VIP',
          expression: "customer_tier == 'gold'",
          targets: [
            { queue: q.vip, expression: 'worker.level >= 4', timeout: 1800 },
            { queue: q.vip, expression: "worker.skills HAS 'vip'", timeout: 3600 },
          ],
        },
      ],
      default_filter: { queue: q.general },
    },
  };
}

export interface DemoTask {
  key: string;
  role: 'filler' | 'backlog' | 'scenario';
  channel: ChannelKey;
  attributes: Record<string, string | number | boolean>;
}

/**
 * Fillers are created first and accepted so that specific workers are genuinely at capacity.
 * Two general chat fillers occupy ann and ben (one chat slot each); one gold filler occupies dev.
 */
export const FILLERS: DemoTask[] = [
  {
    key: 'filler_general_1',
    role: 'filler',
    channel: 'chat',
    attributes: { type: 'chat', language: 'en', demo_role: 'filler' },
  },
  {
    key: 'filler_general_2',
    role: 'filler',
    channel: 'chat',
    attributes: { type: 'chat', language: 'en', demo_role: 'filler' },
  },
  {
    key: 'filler_vip',
    role: 'filler',
    channel: 'chat',
    attributes: { type: 'chat', language: 'en', customer_tier: 'gold', demo_role: 'filler' },
  },
];

/** Older gold tasks that queue up ahead of the `backlog` scenario task (dev is full). */
export const BACKLOG: DemoTask[] = [1, 2, 3].map((n) => ({
  key: `backlog_${n}`,
  role: 'backlog' as const,
  channel: 'chat' as const,
  attributes: { type: 'chat', language: 'en', customer_tier: 'gold', demo_role: 'backlog' },
}));

export interface Scenario extends DemoTask {
  key: ScenarioKey;
  role: 'scenario';
  /** What a correct explanation must say. */
  expectedVerdict: string;
}

export const SCENARIOS: Scenario[] = [
  {
    key: 'noSkillMatch',
    role: 'scenario',
    channel: 'chat',
    attributes: { type: 'chat', language: 'en', required_skill: 'billing' },
    expectedVerdict: 'Billing filter matched; no worker has the billing skill, in either step.',
  },
  {
    key: 'allOffline',
    role: 'scenario',
    channel: 'chat',
    attributes: { type: 'chat', language: 'fr' },
    expectedVerdict:
      'Language filter; French step skipped (skip_if workers.available == 0); the only French speaker (fay) is Offline.',
  },
  {
    key: 'chatCapacityFull',
    role: 'scenario',
    channel: 'chat',
    attributes: { type: 'chat', language: 'en' },
    expectedVerdict:
      'Default filter -> General; ann and ben are Available but at chat capacity 1/1; eli and fay are Offline.',
  },
  {
    key: 'wrongChannel',
    role: 'scenario',
    channel: 'sms',
    attributes: { type: 'sms', language: 'en' },
    expectedVerdict:
      'Default filter -> General; ann has the sms channel unavailable, ben has sms capacity 0; eli and fay are Offline.',
  },
  {
    key: 'backlog',
    role: 'scenario',
    channel: 'chat',
    attributes: { type: 'chat', language: 'en', customer_tier: 'gold' },
    expectedVerdict:
      'VIP filter; dev is eligible but at chat capacity, and 3 older gold tasks are ahead (position 4).',
  },
];
