/**
 * Edits to a workflow configuration. Every function returns a new object and leaves alone what the
 * editor does not show (priority, order_by, ...), so the result can be pasted back into Twilio.
 * Shape: https://www.twilio.com/docs/taskrouter/workflow-configuration
 */
export interface Target {
  queue?: string;
  expression?: string;
  skip_if?: string;
  timeout?: number;
}
export interface Filter {
  filter_friendly_name?: string;
  expression?: string;
  targets?: Target[];
}
export interface WorkflowConfig {
  task_routing: { filters?: Filter[]; default_filter?: Target };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const listOf = (v: unknown, each: (x: unknown) => boolean): boolean =>
  v === undefined || (Array.isArray(v) && v.every(each));

/** Null if the saved text is not something the editor can show. */
export function readConfig(text: string): WorkflowConfig | null {
  let c: unknown;
  try {
    c = JSON.parse(text);
  } catch {
    return null;
  }
  const r = isObject(c) ? c.task_routing : null;
  const ok =
    isObject(r) &&
    (r.default_filter === undefined || isObject(r.default_filter)) &&
    listOf(r.filters, (f) => isObject(f) && listOf(f.targets, isObject));
  return ok ? (c as unknown as WorkflowConfig) : null;
}

/** Sets the given fields; an empty or missing value removes the field. */
function patch<T extends object>(old: T, change: Partial<T>): T {
  const next = { ...old, ...change };
  for (const k of Object.keys(change) as (keyof T)[])
    if (next[k] === undefined || next[k] === '') delete next[k];
  return next;
}

export const filtersOf = (c: WorkflowConfig): Filter[] => c.task_routing.filters ?? [];

const withFilters = (c: WorkflowConfig, filters: Filter[]): WorkflowConfig => ({
  ...c,
  task_routing: { ...c.task_routing, filters },
});

const replace = <T>(list: T[], i: number, item: T): T[] => list.map((x, j) => (j === i ? item : x));

export const editFilter = (c: WorkflowConfig, i: number, change: Partial<Filter>): WorkflowConfig =>
  withFilters(c, replace(filtersOf(c), i, patch(filtersOf(c)[i] ?? {}, change)));

export const removeFilter = (c: WorkflowConfig, i: number): WorkflowConfig =>
  withFilters(
    c,
    filtersOf(c).filter((_f, j) => j !== i),
  );

/** Swaps a filter with the one above it. Order matters: the first match wins. */
export function moveUp(c: WorkflowConfig, i: number): WorkflowConfig {
  const list = [...filtersOf(c)];
  const [f] = list.splice(i, 1);
  if (f) list.splice(Math.max(0, i - 1), 0, f);
  return withFilters(c, list);
}

export const addFilter = (c: WorkflowConfig, queue: string): WorkflowConfig =>
  withFilters(c, [
    ...filtersOf(c),
    { filter_friendly_name: 'New filter', expression: '', targets: [{ queue }] },
  ]);

export function editStep(
  c: WorkflowConfig,
  i: number,
  step: number,
  change: Partial<Target>,
): WorkflowConfig {
  const targets = filtersOf(c)[i]?.targets ?? [];
  return editFilter(c, i, { targets: replace(targets, step, patch(targets[step] ?? {}, change)) });
}

export const addStep = (c: WorkflowConfig, i: number, queue: string): WorkflowConfig =>
  editFilter(c, i, { targets: [...(filtersOf(c)[i]?.targets ?? []), { queue }] });

export function removeStep(c: WorkflowConfig, i: number, step: number): WorkflowConfig {
  const targets = [...(filtersOf(c)[i]?.targets ?? [])];
  const [gone] = targets.splice(step, 1);
  const next = targets[step];
  // A step without a queue uses the one before it, so it must keep the queue it had.
  if (gone?.queue && next && !next.queue) targets[step] = { ...next, queue: gone.queue };
  return editFilter(c, i, { targets });
}

/** An empty queue removes the default filter. */
export function editDefault(c: WorkflowConfig, queue: string): WorkflowConfig {
  const routing = { ...c.task_routing };
  if (queue) routing.default_filter = { ...routing.default_filter, queue };
  else delete routing.default_filter;
  return { ...c, task_routing: routing };
}
