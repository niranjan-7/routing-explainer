import type { TimelineEvent } from './types';

/**
 * Raw event as the twilio SDK returns it (fields per
 * https://www.twilio.com/docs/taskrouter/api/event : event_type, event_date, description,
 * resource_sid, event_data).
 */
export interface RawEvent {
  eventType: string;
  eventDate: Date | string;
  /** Millisecond time; `eventDate` only has seconds. */
  eventDateMs?: number;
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
  'task.deleted': { text: () => 'Task deleted', tone: 'info' },
  'workflow.timeout': {
    text: () => 'Reached the end of the workflow without being accepted',
    tone: 'bad',
  },
  'workflow.skipped': { text: () => 'Skipped out of the workflow (skip_if)', tone: 'bad' },
};

/** Key names seen on live events (2026-12-21); the docs do not list them for these event types. */
const nameIn = (e: RawEvent, key: 'task_queue_name' | 'worker_name'): string | undefined => {
  const v = (e.eventData as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === 'string' && v ? v : undefined;
};

/**
 * TaskRouter stamps one routing move's events within a few ms and in no useful order (e.g.
 * `workflow.target-matched` before `task.created`). Events this close together are shown in the
 * order they logically happen instead.
 */
const SAME_MOVE_MS = 50;
const ORDER = [
  'task.created',
  'workflow.entered',
  // A missed or refused offer is what sends the task back through its step.
  'reservation.timeout',
  'reservation.rejected',
  'task-queue.timeout',
  'task-queue.moved',
  'workflow.target-matched',
  'task-queue.entered',
];
const rank = (e: RawEvent): number => {
  const i = ORDER.indexOf(e.eventType);
  return i === -1 ? ORDER.length : i;
};

/** Oldest first, with the events of one routing move in their logical order. */
export function sortEvents(raw: RawEvent[]): { e: RawEvent; ms: number }[] {
  // The list order is not documented either.
  const sorted = raw
    .map((e) => ({ e, ms: e.eventDateMs ?? new Date(e.eventDate).getTime(), move: 0 }))
    .filter(({ ms }) => !Number.isNaN(ms))
    .sort((a, b) => a.ms - b.ms);
  sorted.forEach((x, i) => {
    const prev = sorted[i - 1];
    if (prev) x.move = prev.move + (x.ms - prev.ms > SAME_MOVE_MS ? 1 : 0);
  });
  return sorted.sort((a, b) => a.move - b.move || rank(a.e) - rank(b.e));
}

export function buildTimeline(raw: RawEvent[]): TimelineEvent[] {
  return sortEvents(raw).map(({ e, ms }) => {
    const queueName = nameIn(e, 'task_queue_name');
    const workerName = nameIn(e, 'worker_name');
    const spec = SPECS[e.eventType];
    return {
      at: new Date(ms).toISOString(),
      eventType: e.eventType,
      label: spec ? spec.text(queueName, workerName) : e.description || e.eventType,
      tone: spec?.tone ?? 'info',
      ...(queueName ? { queueName } : {}),
      ...(workerName ? { workerName } : {}),
    };
  });
}
