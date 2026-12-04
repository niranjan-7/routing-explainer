import type { TimelineEvent } from './types';

/**
 * Raw event as the twilio SDK returns it (fields per
 * https://www.twilio.com/docs/taskrouter/api/event : event_type, event_date, description,
 * resource_sid, event_data).
 */
export interface RawEvent {
  eventType: string;
  eventDate: Date | string;
  description?: string;
  resourceSid?: string;
  eventData?: unknown;
}

/** Event types and meanings: https://www.twilio.com/docs/taskrouter/api/event/reference */
type Spec = { text: (q?: string, w?: string) => string; tone: TimelineEvent['tone'] };
const at = (prefix: string, v?: string) => (v ? `${prefix} ${v}` : '');
const SPECS: Record<string, Spec> = {
  'task.created': { text: () => 'Task created', tone: 'info' },
  'workflow.entered': { text: () => 'Entered the workflow', tone: 'info' },
  'workflow.target-matched': { text: (q) => `Matched a routing step${at(':', q)}`, tone: 'info' },
  'task-queue.entered': { text: (q) => `Entered queue${at('', q)}`, tone: 'info' },
  'task-queue.moved': { text: (q) => `Left queue${at('', q)} for the next step`, tone: 'info' },
  'task-queue.timeout': { text: (q) => `Step timed out in queue${at('', q)}`, tone: 'bad' },
  'reservation.created': {
    text: (_q, w) => `Reserved for${at('', w) || ' a worker'}`,
    tone: 'info',
  },
  'reservation.accepted': {
    text: (_q, w) => `Accepted by${at('', w) || ' a worker'}`,
    tone: 'good',
  },
  'reservation.rejected': {
    text: (_q, w) => `Rejected by${at('', w) || ' a worker'}`,
    tone: 'bad',
  },
  'reservation.timeout': { text: (_q, w) => `Reservation timed out${at(' for', w)}`, tone: 'bad' },
  'reservation.canceled': { text: () => 'Reservation canceled', tone: 'bad' },
  'reservation.rescinded': {
    text: () => 'Reservation rescinded (another worker accepted)',
    tone: 'info',
  },
  'reservation.failed': { text: () => 'Reservation failed, not assigned', tone: 'bad' },
  'reservation.wrapup': { text: () => 'Worker wrapping up', tone: 'info' },
  'reservation.completed': { text: () => 'Reservation completed', tone: 'good' },
  'task.updated': { text: () => 'Task attributes changed', tone: 'info' },
  'task.wrapup': { text: () => 'Task moved to wrap-up', tone: 'info' },
  'task.completed': { text: () => 'Task completed', tone: 'good' },
  'task.canceled': { text: () => 'Task canceled', tone: 'bad' },
  'workflow.timeout': {
    text: () => 'Reached the end of the workflow without being accepted',
    tone: 'bad',
  },
  'workflow.skipped': { text: () => 'Skipped out of the workflow (skip_if)', tone: 'bad' },
};

/**
 * UNVERIFIED: the docs do not name the keys inside event_data for queue and reservation events
 * (they list Task/Worker/TaskQueueSid fields for the callback). We try the likely snake_case names
 * and fall back to no name; the label then simply omits it.
 */
function pick(data: unknown, keys: string[]): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const d = data as Record<string, unknown>;
  for (const k of keys) if (typeof d[k] === 'string' && d[k]) return d[k] as string;
  return undefined;
}
export const queueSidOf = (e: RawEvent) => pick(e.eventData, ['task_queue_sid', 'taskqueue_sid']);
export const workerSidOf = (e: RawEvent) => pick(e.eventData, ['worker_sid']);

export function buildTimeline(
  raw: RawEvent[],
  names: { queues: Record<string, string>; workers: Record<string, string> },
): TimelineEvent[] {
  return (
    raw
      .map((e) => {
        const date = new Date(e.eventDate);
        return { e, date };
      })
      .filter(({ date }) => !Number.isNaN(date.getTime()))
      // Ordering is not documented for the Events list, so sort here (stable for equal times).
      .sort((a, b) => a.date.getTime() - b.date.getTime())
      .map(({ e, date }) => {
        const qs = queueSidOf(e);
        const ws = workerSidOf(e);
        const queueName = qs ? names.queues[qs] : undefined;
        const workerName = ws ? names.workers[ws] : undefined;
        const spec = SPECS[e.eventType];
        const out: TimelineEvent = {
          at: date.toISOString(),
          eventType: e.eventType,
          label: spec ? spec.text(queueName, workerName) : e.description || e.eventType,
          tone: spec?.tone ?? 'info',
        };
        if (queueName) out.queueName = queueName;
        if (workerName) out.workerName = workerName;
        return out;
      })
  );
}
