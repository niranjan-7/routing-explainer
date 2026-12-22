import type { RawEvent } from '../src/timeline';

export const T0 = Date.parse('2026-12-20T10:00:00Z');
export const TASK = 'WT' + 'f'.repeat(32);
export const OFF = 'WA_off';
export const ON = 'WA_on';
export const HISTORY_ACTIVITIES = [
  { sid: OFF, friendlyName: 'Offline', available: false },
  { sid: ON, friendlyName: 'Available', available: true },
];

/** An event `ms` after T0, shaped like the live ones (attributes are JSON text). */
export const event = (ms: number, eventType: string, data: Record<string, unknown>): RawEvent => ({
  eventType,
  eventDate: new Date(Math.floor((T0 + ms) / 1000) * 1000),
  eventDateMs: T0 + ms,
  eventData: data,
});

const task = {
  task_sid: TASK,
  task_attributes: JSON.stringify({ lang: 'fr', secret: 'task-secret' }),
  task_channel_unique_name: 'chat',
  workflow_name: 'Main',
};
export const taskEvent = (ms: number, type: string, data: Record<string, unknown> = {}) =>
  event(ms, type, { ...task, ...data });
export const matched = (ms: number, data: Record<string, unknown> = {}) =>
  taskEvent(ms, 'workflow.target-matched', {
    workflow_filter_name: 'French',
    workflow_filter_expression: 'lang == "fr"',
    task_queue_name: 'Support',
    task_queue_target_expression: 'skills HAS "support"',
    workflow_filter_target_expression: 'task.lang IN worker.langs',
    ...data,
  });
export const workerData = (name: string, attributes: unknown, activity = ON) => ({
  worker_sid: `WK_${name}`,
  worker_name: name,
  worker_attributes: JSON.stringify(attributes),
  worker_activity_sid: activity,
});
export const SKILLED = { skills: ['support'], langs: ['fr'], secret: 'worker-secret' };
export const offer = (ms: number, type: string, name: string, id = name) =>
  taskEvent(ms, `reservation.${type}`, {
    ...workerData(name, SKILLED),
    reservation_sid: `WR_${id}`,
  });

/** ann misses it, then ben accepts; completed later. */
export const ACCEPTED: RawEvent[] = [
  matched(0),
  taskEvent(5, 'task.created'),
  offer(100, 'created', 'ann'),
  offer(30_100, 'timeout', 'ann'),
  matched(30_110, { task_re_evaluated_reason: 'reservation_timeout' }),
  offer(30_200, 'created', 'ben'),
  offer(33_000, 'accepted', 'ben'),
  taskEvent(300_000, 'task.completed', { task_completed_reason: 'solved' }),
];
/** Step 1 times out, step 2 is skipped, the default filter's step ends in a cancel. */
export const CANCELED: RawEvent[] = [
  matched(0),
  taskEvent(5, 'task.created'),
  matched(60_000, { target_changed_reason: 'timeout', task_queue_name: 'Backup' }),
  matched(60_100, {
    target_changed_reason: 'skipped',
    workflow_filter_name: 'default_rule',
    workflow_filter_expression: '1==1',
    workflow_filter_target_expression: null,
    task_queue_name: 'Everyone',
  }),
  taskEvent(120_000, 'task.canceled', { task_canceled_reason: 'hangup' }),
];
