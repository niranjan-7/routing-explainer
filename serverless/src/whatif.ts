import type { RoutingData } from './data';
import { buildReport, selectChannelCandidates } from './report';
import type { JsonValue, WhatIfChanges, WhatIfResponse, WorkerChange } from './types';

/** A change request we can't use. The message is written for supervisors. */
export class BadChanges extends Error {}

type Unchannelled = Omit<RoutingData, 'workerChannels'>;

const MAX_LENGTH = 20_000;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function parseAttributes(v: unknown): Record<string, JsonValue> {
  if (!isObject(v)) throw new BadChanges('The attribute changes are not readable.');
  for (const name of Object.keys(v)) {
    if (!NAME.test(name) || name.split('.').some((s) => UNSAFE.has(s)))
      throw new BadChanges(`"${name}" is not a valid attribute name.`);
  }
  return v as Record<string, JsonValue>;
}

/** Checks the shape only; whether the workers and activities exist is checked in `apply`. */
export function parseChanges(text: string | undefined): WhatIfChanges {
  if (!text) throw new BadChanges('Add at least one change to try.');
  if (text.length > MAX_LENGTH) throw new BadChanges('That is too many changes to try at once.');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  if (!isObject(raw)) throw new BadChanges('The changes are not readable.');
  const out: WhatIfChanges = {};
  if (raw.workers !== undefined) {
    if (!isObject(raw.workers)) throw new BadChanges('The changes are not readable.');
    const workers: [string, WorkerChange][] = Object.entries(raw.workers).map(([sid, c]) => {
      if (!isObject(c)) throw new BadChanges('The changes are not readable.');
      const change: WorkerChange = {};
      if (c.attributes !== undefined) change.attributes = parseAttributes(c.attributes);
      if (c.activitySid !== undefined) change.activitySid = String(c.activitySid);
      if (c.capacity !== undefined) {
        if (!Number.isInteger(c.capacity) || (c.capacity as number) < 0)
          throw new BadChanges('Capacity must be a whole number, 0 or more.');
        change.capacity = c.capacity as number;
      }
      if (c.channelAvailable !== undefined) change.channelAvailable = c.channelAvailable === true;
      return [sid, change];
    });
    out.workers = Object.fromEntries(workers);
  }
  if (raw.task !== undefined) {
    if (!isObject(raw.task)) throw new BadChanges('The changes are not readable.');
    out.task = { attributes: parseAttributes(raw.task.attributes) };
  }
  if (Object.keys(out.workers ?? {}).length === 0 && !out.task)
    throw new BadChanges('Add at least one change to try.');
  return out;
}

/** A copy of the attributes with the named ones set (or removed, for null). */
export function withAttributes(
  attributes: Record<string, JsonValue>,
  changes: Record<string, JsonValue> = {},
): Record<string, JsonValue> {
  const copy = JSON.parse(JSON.stringify(attributes)) as Record<string, JsonValue>;
  for (const [name, value] of Object.entries(changes)) {
    const path = name.split('.');
    const leaf = path.pop() as string;
    let at = copy;
    for (const seg of path) {
      const next = Object.prototype.hasOwnProperty.call(at, seg) ? at[seg] : undefined;
      if (!isObject(next)) at[seg] = {};
      at = at[seg] as Record<string, JsonValue>;
    }
    if (value === null) delete at[leaf];
    else at[leaf] = value;
  }
  return copy;
}

function apply<T extends Unchannelled>(data: T, changes: WhatIfChanges): T {
  const known = new Set(data.workers.map((w) => w.sid));
  for (const sid of Object.keys(changes.workers ?? {})) {
    if (!known.has(sid)) throw new BadChanges('One of the workers no longer exists.');
  }
  const workers = data.workers.map((w) => {
    const c = changes.workers?.[w.sid];
    if (!c) return w;
    const activity = data.activities.find((a) => a.sid === (c.activitySid ?? w.activitySid));
    if (c.activitySid && !activity) throw new BadChanges('One of the activities no longer exists.');
    return {
      ...w,
      attributes: withAttributes(w.attributes, c.attributes),
      activitySid: activity?.sid ?? w.activitySid,
      activityName: activity?.friendlyName ?? w.activityName,
    };
  });
  if (!changes.task) return { ...data, workers };
  // Different attributes can pick a different filter, so the task starts the workflow afresh.
  const attributes = withAttributes(data.task.attributes, changes.task.attributes);
  const task = { ...data.task, attributes, ageSeconds: 0, queueSid: null, queueName: null };
  return { ...data, workers, task };
}

/** Workers whose real capacity is needed for the report with or without the changes. */
export function whatIfCandidates(data: Unchannelled, changes: WhatIfChanges): string[] {
  const after = selectChannelCandidates(apply(data, changes));
  return [...new Set([...selectChannelCandidates(data), ...after])];
}

/** `data` must hold the capacity of everyone in `whatIfCandidates`. */
export function whatIf(data: RoutingData, changes: WhatIfChanges, now?: Date): WhatIfResponse {
  const changed = apply(data, changes);
  const workerChannels = { ...data.workerChannels };
  for (const [sid, c] of Object.entries(changes.workers ?? {})) {
    if (!(sid in workerChannels) || (c.capacity === undefined && c.channelAvailable === undefined))
      continue; // not looked up: this worker is held back by something else anyway
    const real = workerChannels[sid];
    workerChannels[sid] = {
      assigned: real?.assigned ?? 0,
      configured: c.capacity ?? real?.configured ?? 1,
      available: c.channelAvailable ?? real?.available ?? true,
    };
  }
  const notes = [
    'This shows who could take the task, not who TaskRouter would pick.',
    ...(changes.task
      ? ['With changed task attributes, the task is treated as if it entered the workflow now.']
      : []),
  ];
  return {
    before: buildReport(data, now),
    after: buildReport({ ...changed, workerChannels }, now),
    notes,
  };
}
