import type { JsonValue, RoutingReport, WhatIfChanges, WorkerCell, WorkerRow } from './types';

/** One pretend change, as the panel lists it. */
export interface Draft {
  /** `task` or a worker SID. */
  target: string;
  /** An attribute name prefixed with `attr:`, or one of the other fields. */
  field: 'activity' | 'capacity' | 'channel' | `attr:${string}`;
  value: JsonValue;
  /** What the list shows, e.g. `Ann: skills = ["billing"]`. */
  label: string;
}

/** Shows a value so that `parseValue` reads the same value back. */
export function showValue(v: JsonValue | undefined): string {
  if (v === undefined) return '';
  if (typeof v !== 'string') return JSON.stringify(v);
  const read = parseValue(v);
  return 'value' in read && read.value === v ? v : JSON.stringify(v);
}

/** Text is taken as it is unless it looks like JSON: `5`, `true`, `["a", "b"]`. Empty removes. */
export function parseValue(text: string): { value: JsonValue } | { error: string } {
  const t = text.trim();
  if (t === '') return { value: null };
  try {
    return { value: JSON.parse(t) as JsonValue };
  } catch {
    if (/^[[{"]/.test(t))
      return { error: 'This list is not complete. Write it like ["billing", "sales"].' };
    return { value: t };
  }
}

export function readAttribute(
  attributes: Record<string, JsonValue>,
  name: string,
): JsonValue | undefined {
  let at: JsonValue | undefined = attributes;
  for (const seg of name.split('.')) {
    if (at === null || typeof at !== 'object' || Array.isArray(at)) return undefined;
    at = Object.prototype.hasOwnProperty.call(at, seg) ? at[seg] : undefined;
  }
  return at;
}

export function toChanges(drafts: Draft[]): WhatIfChanges {
  const changes: WhatIfChanges = {};
  for (const d of drafts) {
    if (d.target === 'task') {
      changes.task = changes.task ?? { attributes: {} };
      changes.task.attributes[d.field.slice(5)] = d.value;
      continue;
    }
    changes.workers = changes.workers ?? {};
    const w = (changes.workers[d.target] = changes.workers[d.target] ?? {});
    if (d.field === 'activity') w.activitySid = d.value as string;
    else if (d.field === 'capacity') w.capacity = d.value as number;
    else if (d.field === 'channel') w.channelAvailable = d.value as boolean;
    else w.attributes = { ...w.attributes, [d.field.slice(5)]: d.value };
  }
  return changes;
}

export interface Difference {
  worker: WorkerRow;
  before: WorkerCell | undefined;
  after: WorkerCell | undefined;
}

const cellNow = (r: RoutingReport, sid: string): WorkerCell | undefined =>
  r.currentTargetIndex === null
    ? undefined
    : r.workers.find((w) => w.sid === sid)?.cells[r.currentTargetIndex];

/** Workers whose answer for the task's current step differs, those who gain it first. */
export function differences(before: RoutingReport, after: RoutingReport): Difference[] {
  return after.workers
    .map((worker) => ({
      worker,
      before: cellNow(before, worker.sid),
      after: cellNow(after, worker.sid),
    }))
    .filter((d) => JSON.stringify(d.before) !== JSON.stringify(d.after))
    .sort((a, b) => Number(b.after?.eligible ?? false) - Number(a.after?.eligible ?? false));
}
