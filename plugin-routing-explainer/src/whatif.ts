import type {
  JsonValue,
  RoutingReport,
  SuggestedFix,
  WhatIfChanges,
  WorkerCell,
  WorkerRow,
} from './types';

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

/** A suggested fix as the changes the panel lists, worded as something to do. */
export function fixToDrafts(fix: SuggestedFix, report: RoutingReport): Draft[] {
  const { change, workerSid: target, workerName: who } = fix;
  const channel = report.task.channel;
  const current = report.workers.find((w) => w.sid === target)?.attributes ?? {};
  const drafts: Draft[] = [];
  const add = (field: Draft['field'], value: JsonValue, label: string) =>
    drafts.push({ target, field, value, label: `${who}: ${label}` });
  for (const [name, value] of Object.entries(change.attributes ?? {})) {
    const now = readAttribute(current, name);
    const had = Array.isArray(now) ? now : [];
    const extra = Array.isArray(value) ? value.filter((v) => !had.includes(v)) : [];
    add(
      `attr:${name}`,
      value,
      extra.length > 0 && extra.length + had.length === (value as JsonValue[]).length
        ? `add ${extra.map((v) => JSON.stringify(v)).join(' and ')} to ${name}`
        : `set ${name} to ${showValue(value)}`,
    );
  }
  if (change.activitySid !== undefined) {
    const name = report.activities.find((a) => a.sid === change.activitySid)?.friendlyName;
    add('activity', change.activitySid, `go ${name ?? change.activitySid}`);
  }
  if (change.channelAvailable !== undefined)
    add('channel', change.channelAvailable, `accept ${channel} tasks`);
  if (change.capacity !== undefined)
    add('capacity', change.capacity, `raise ${channel} capacity to ${change.capacity}`);
  return drafts;
}

/** All of a fix in one line: `hal: go Available and raise chat capacity to 2`. */
export const fixText = (drafts: Draft[], who: string): string =>
  `${who}: ${drafts.map((d) => d.label.slice(who.length + 2)).join(', and ')}`;
