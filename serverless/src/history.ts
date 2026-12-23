import { evaluate, explainFailure, type Value } from '@routing-explainer/expr';
import {
  collectIdentifiers,
  pickPaths,
  ReportError,
  tryParse,
  workerContext,
  type Path,
} from './report';
import { sortEvents, type RawEvent } from './timeline';
import type {
  Evidence,
  FinishedOutcome,
  HistoryOffer,
  HistoryResponse,
  HistoryStep,
  HistoryWorker,
  JsonValue,
  OfferResult,
} from './types';

/**
 * Rebuilds what happened to a task from its TaskRouter events alone, so it works after the task is
 * gone and after the workflow was changed. OBSERVED on live events (2026-12-22): every task event
 * carries the task's attributes, `workflow.target-matched` also the filter, step and queue
 * expressions as they were, and every worker event the worker's attributes and activity. The docs
 * list the event types but not these fields:
 * https://www.twilio.com/docs/taskrouter/api/event/reference
 */

type Fields = Record<string, unknown>;
const fields = (e: RawEvent): Fields => (e.eventData ?? {}) as Fields;
const text = (e: RawEvent, key: string): string | null => {
  const v = fields(e)[key];
  return typeof v === 'string' && v !== '' ? v : null;
};
export function jsonField(e: RawEvent, key: string): Record<string, JsonValue> | null {
  const v = fields(e)[key];
  try {
    const parsed: unknown = typeof v === 'string' ? JSON.parse(v) : v;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, JsonValue>)
      : null;
  } catch {
    return null;
  }
}
export const msOf = (e: RawEvent): number => e.eventDateMs ?? new Date(e.eventDate).getTime();
export const str = (e: RawEvent, key: string): string => text(e, key) ?? '';
const iso = (ms: number): string => new Date(ms).toISOString();

const RESULTS: Record<string, OfferResult> = {
  'reservation.accepted': 'accepted',
  'reservation.rejected': 'rejected',
  'reservation.timeout': 'timeout',
  'reservation.canceled': 'canceled',
  'reservation.rescinded': 'rescinded',
  'reservation.failed': 'failed',
};
const ENDS: Record<string, FinishedOutcome> = {
  'task.completed': 'completed',
  'task.canceled': 'canceled',
  'task.deleted': 'deleted',
};

export interface KnownWorker {
  sid: string;
  friendlyName: string;
  attributes: Record<string, JsonValue>;
  activitySid: string;
  /** Deleted since; the state is the one at its deletion. */
  deleted: boolean;
}

/** What the task's own events tell. `decidedMs` is the moment to compare workers at. */
export interface Story {
  task: HistoryResponse['task'];
  /** All attributes, for evaluating. Only the referenced ones are returned. */
  taskAttributes: Record<string, JsonValue>;
  steps: HistoryStep[];
  offers: HistoryOffer[];
  decidedMs: number;
  /** The step the task was on at that moment. */
  decidedStep: HistoryStep | null;
  /** Workers it had been offered to by then, exactly as recorded with the offer. */
  offered: Omit<KnownWorker, 'deleted'>[];
  fromStart: boolean;
}

export function readStory(taskSid: string, raw: RawEvent[]): Story {
  const events = sortEvents(raw);
  const first = events[0];
  if (!first)
    throw new ReportError(
      'There is no record of this task. TaskRouter keeps events for 30 days, and new ones can take a few seconds to appear.',
      'task_not_found',
    );

  const steps: HistoryStep[] = [];
  const offers: (HistoryOffer & { reservation: string | null; ms: number; activitySid: string })[] =
    [];
  let end: { ms: number; outcome: FinishedOutcome; reason: string | null } | null = null;
  let taskAttributes: Record<string, JsonValue> = {};
  let decidedAttributes: Record<string, JsonValue> | null = null;

  for (const { e, ms } of events) {
    taskAttributes = jsonField(e, 'task_attributes') ?? taskAttributes;
    if (e.eventType === 'workflow.target-matched') {
      const isDefault = text(e, 'workflow_filter_name') === 'default_rule';
      const changed = text(e, 'target_changed_reason');
      const last = steps[steps.length - 1];
      const step: HistoryStep = {
        at: iso(ms),
        until: null,
        reachedBy:
          changed === 'timeout' || changed === 'skipped' ? changed : last ? 'other' : 'start',
        filterName: isDefault ? null : text(e, 'workflow_filter_name'),
        isDefault,
        filterExpression: isDefault ? null : text(e, 'workflow_filter_expression'),
        queueName: text(e, 'task_queue_name'),
        queueExpression: text(e, 'task_queue_target_expression'),
        targetExpression: text(e, 'workflow_filter_target_expression'),
      };
      // After a missed offer TaskRouter matches the same step again: the task did not move.
      const again =
        last !== undefined &&
        changed === null &&
        (['filterExpression', 'queueName', 'targetExpression'] as const).every(
          (k) => last[k] === step[k],
        );
      if (again) continue;
      if (last) last.until = iso(ms);
      steps.push(step);
    } else if (e.eventType === 'reservation.created') {
      offers.push({
        at: iso(ms),
        ms,
        answeredAt: null,
        workerSid: text(e, 'worker_sid') ?? '',
        workerName: text(e, 'worker_name') ?? 'a worker',
        result: 'open',
        attributes: jsonField(e, 'worker_attributes') ?? {},
        reservation: text(e, 'reservation_sid'),
        activitySid: str(e, 'worker_activity_sid'),
      });
    } else if (RESULTS[e.eventType]) {
      const offer = offers.find((o) => o.reservation === text(e, 'reservation_sid'));
      const result = RESULTS[e.eventType] as OfferResult;
      // An accepted reservation can still be canceled later: the answer was "accepted".
      if (offer && offer.result === 'open') {
        offer.result = result;
        offer.answeredAt = iso(ms);
        if (result === 'accepted') decidedAttributes = taskAttributes;
      }
    }
    const outcome = ENDS[e.eventType];
    if (outcome && (!end || end.outcome === 'deleted'))
      end = {
        ms,
        outcome,
        reason: text(e, 'task_canceled_reason') ?? text(e, 'task_completed_reason'),
      };
  }

  const accepted = offers.filter((o) => o.result === 'accepted').pop();
  const decided = accepted ?? offers[offers.length - 1];
  const decidedMs = decided?.ms ?? end?.ms ?? (events[events.length - 1]?.ms as number);
  const lastStep = steps[steps.length - 1];
  if (lastStep && (accepted || end))
    lastStep.until = accepted?.answeredAt ?? iso((end as { ms: number }).ms);
  const decidedStep =
    [...steps].reverse().find((s) => Date.parse(s.at) <= decidedMs + 50) ?? steps[0] ?? null;

  // Only what the recorded expressions read may leave the Function.
  const taskPaths: Path[] = [];
  const workerPaths: Path[] = [];
  for (const s of steps) {
    collectPaths(s.filterExpression, 'task', taskPaths, workerPaths);
    collectPaths(s.targetExpression, 'strict', taskPaths, workerPaths);
    collectPaths(s.queueExpression, 'worker', taskPaths, workerPaths);
  }
  const shown = decidedAttributes ?? taskAttributes;
  return {
    task: {
      sid: taskSid,
      channel: text(first.e, 'task_channel_unique_name') ?? 'unknown',
      workflowName: text(first.e, 'workflow_name'),
      createdAt: iso(first.ms),
      endedAt: end ? iso(end.ms) : null,
      outcome: end?.outcome ?? (accepted ? 'assigned' : 'waiting'),
      reason: end?.reason ?? null,
      attributes: pickPaths(shown, taskPaths),
    },
    taskAttributes: shown,
    steps,
    offers: offers.map((o) => ({
      at: o.at,
      answeredAt: o.answeredAt,
      workerSid: o.workerSid,
      workerName: o.workerName,
      result: o.result,
      attributes: pickPaths(o.attributes, workerPaths),
    })),
    decidedMs,
    decidedStep,
    offered: offers
      .filter((o) => o.ms <= decidedMs)
      .reverse() // the latest offer to someone wins
      .map((o) => ({
        sid: o.workerSid,
        friendlyName: o.workerName,
        attributes: o.attributes,
        activitySid: o.activitySid,
      })),
    fromStart: events.some(({ e }) => e.eventType === 'task.created'),
  };
}

/** Adds the task and worker attributes an expression reads to the two lists. */
export function collectPaths(
  expression: string | null,
  bare: 'task' | 'worker' | 'strict',
  task: Path[],
  worker: Path[],
): void {
  const p = expression ? tryParse(expression) : null;
  if (!p || 'error' in p) return;
  const ids: Path[] = [];
  collectIdentifiers(p.ast, ids);
  for (const id of ids) {
    const [head, ...rest] = id;
    if (head === 'task') task.push(rest);
    else if (head === 'worker') worker.push(rest);
    else if (bare === 'task') task.push(id);
    else if (bare === 'worker') worker.push(id);
  }
}

/** A worker as they were at `Story.decidedMs`, as far as that can be known. */
export interface PastWorker extends KnownWorker {
  attributesEvidence: Evidence;
  activityName: string;
  available: boolean;
  activityEvidence: Evidence;
}

/** Worker events around the decision, of any number of workers. */
export interface WorkerEvidence {
  /** Up to the decision, without gaps. Empty if that can't be promised. */
  before: RawEvent[];
  /** `worker.activity.update` and `worker.attributes.update` after it. */
  after: RawEvent[];
  /** Whether `after` reaches until today for each of the two types. */
  activityComplete: boolean;
  editsComplete: boolean;
}

/** Two events of one update are a few ms apart, and the first already shows both changes. */
const ONE_UPDATE_MS = 1000;

/** The worker at `at`: undoes what changed since, and says how sure that is. */
export function workerAt(
  w: KnownWorker,
  evidence: WorkerEvidence,
  at: number,
): KnownWorker & Pick<PastWorker, 'activityEvidence' | 'attributesEvidence'> {
  const mine = (l: RawEvent[]) =>
    l.filter((e) => str(e, 'worker_sid') === w.sid).sort((a, b) => msOf(a) - msOf(b));
  const before = mine(evidence.before).filter((e) => msOf(e) <= at);
  const after = mine(evidence.after).filter((e) => msOf(e) > at);
  const last = before[before.length - 1];
  const moved = after.find((e) => e.eventType === 'worker.activity.update');
  const edited = after.find((e) => e.eventType === 'worker.attributes.update');

  let activity: [string, Evidence] = [w.activitySid, 'guess'];
  const previous = moved && str(moved, 'worker_previous_activity_sid');
  const lastActivity = last && str(last, 'worker_activity_sid');
  if (previous) activity = [previous, 'recorded'];
  else if (!moved && evidence.activityComplete) activity = [w.activitySid, 'unchanged'];
  else if (lastActivity) activity = [lastActivity, 'recorded'];

  let attributes: [KnownWorker['attributes'], Evidence] = [w.attributes, 'guess'];
  const between = after.find((e) => edited && msOf(e) < msOf(edited) - ONE_UPDATE_MS);
  const recorded =
    (between && jsonField(between, 'worker_attributes')) ??
    (last && jsonField(last, 'worker_attributes'));
  if (!edited && evidence.editsComplete) attributes = [w.attributes, 'unchanged'];
  else if (recorded) attributes = [recorded, 'recorded'];

  return {
    ...w,
    activitySid: activity[0],
    activityEvidence: activity[1],
    attributes: attributes[0],
    attributesEvidence: attributes[1],
  };
}

function judge(story: Story, w: PastWorker): HistoryWorker {
  const worker = workerContext(w);
  const failingClauses: string[] = [];
  const step = story.decidedStep;
  for (const [expression, bareScope] of [
    [step?.queueExpression ?? null, 'worker'],
    [step?.targetExpression ?? null, 'strict'],
  ] as const) {
    const p = expression ? tryParse(expression) : null;
    if (!p) continue;
    if ('error' in p) {
      failingClauses.push(`cannot parse: ${p.error}`);
      continue;
    }
    const task = story.taskAttributes as Record<string, Value>;
    const r = evaluate(p.ast, { bareScope, task, worker });
    if (!r.result) failingClauses.push(...explainFailure(r.trace));
  }
  const offered = story.offered.some((o) => o.sid === w.sid);
  return {
    sid: w.sid,
    friendlyName: w.friendlyName,
    deleted: w.deleted,
    activityName: w.activityName,
    activityEvidence: w.activityEvidence,
    attributesEvidence: w.attributesEvidence,
    verdict: offered
      ? 'offered'
      : failingClauses.length > 0
        ? 'no_match'
        : w.available
          ? 'could'
          : 'unavailable',
    failingClauses: offered ? [] : failingClauses,
  };
}

const RANK: HistoryWorker['verdict'][] = ['offered', 'could', 'unavailable', 'no_match'];

export function buildHistory(
  story: Story,
  past: PastWorker[],
  now: Date = new Date(),
): HistoryResponse {
  const workers = past
    .map((w) => judge(story, w))
    .sort(
      (a, b) =>
        RANK.indexOf(a.verdict) - RANK.indexOf(b.verdict) ||
        a.friendlyName.localeCompare(b.friendlyName),
    );
  const notes: string[] = [
    'How busy each worker was is not recorded, so someone listed as available may have had no room.',
  ];
  if (!story.fromStart)
    notes.unshift('The beginning is missing: TaskRouter keeps events for only 30 days.');
  if (workers.some((w) => w.activityEvidence === 'guess' || w.attributesEvidence === 'guess'))
    notes.unshift(
      'Entries marked "guess" use today\'s value: the worker changed since then and no event shows the old one.',
    );
  return {
    generatedAt: now.toISOString(),
    task: story.task,
    summary: summarise(story, workers),
    steps: story.steps,
    offers: story.offers,
    decidedAt: iso(story.decidedMs),
    workers,
    notes,
  };
}

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

function summarise(story: Story, workers: HistoryWorker[]): string {
  const { task, offers, decidedStep: step, steps } = story;
  const created = Date.parse(task.createdAt);
  const accepted = offers.filter((o) => o.result === 'accepted').pop();
  // The default order: https://www.twilio.com/docs/taskrouter/order-workers
  const where = step
    ? `${step.isDefault ? 'the default filter' : step.filterName ? `filter "${step.filterName}"` : 'an unnamed filter'} and queue ${step.queueName ?? 'unknown'}`
    : null;
  const others = workers.filter((w) => w.verdict === 'could').length;
  const sure = workers.every(
    (w) => w.activityEvidence !== 'guess' && w.attributesEvidence !== 'guess',
  );
  const missed = offers.filter((o) => o !== accepted).length;
  const parts: string[] = [];
  if (accepted) {
    const after = duration(Date.parse(accepted.answeredAt ?? accepted.at) - created);
    parts.push(
      `${accepted.workerName} accepted this task after ${after}${where ? `, through ${where}` : ''}.`,
    );
    if (missed > 0)
      parts.push(`${missed} other offer${missed === 1 ? ' was' : 's were'} not accepted.`);
    parts.push(
      others === 0
        ? sure
          ? 'Nobody else matched and was available at that moment.'
          : 'Probably nobody else matched and was available at that moment.'
        : `${others} other worker${others === 1 ? '' : 's'} also matched and ${others === 1 ? 'was' : 'were'} available, but may have had no room. Among those with room, TaskRouter by default picks whoever has been without a task the longest.`,
    );
    return parts.join(' ');
  }
  const verb = { completed: 'completed', canceled: 'canceled', deleted: 'deleted' } as const;
  if (task.outcome === 'waiting' || task.outcome === 'assigned')
    parts.push('This task has not been accepted by anyone yet.');
  else
    parts.push(
      `This task was ${verb[task.outcome]} after ${duration(Date.parse(task.endedAt as string) - created)} without being accepted${task.reason ? ` (${task.reason})` : ''}.`,
    );
  if (where && steps.length > 0)
    parts.push(
      `It got as far as step ${steps.length}: ${steps.at(-1) === step ? where : `queue ${steps.at(-1)?.queueName ?? 'unknown'}`}.`,
    );
  if (offers.length > 0)
    parts.push(
      `It was offered ${offers.length === 1 ? 'once' : `${offers.length} times`}, last to ${offers[offers.length - 1]?.workerName}.`,
    );
  else if (others > 0)
    parts.push(
      `At the end ${others} worker${others === 1 ? '' : 's'} matched and ${others === 1 ? 'was' : 'were'} available, but probably had no room for it.`,
    );
  else if (workers.length > 0)
    parts.push(`At the end ${sure ? '' : 'probably '}nobody matched and was available.`);
  return parts.join(' ');
}
