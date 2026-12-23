import {
  evaluate,
  explainFailure,
  parse,
  ParseError,
  type Ast,
  type EvalContext,
  type Value,
} from '@routing-explainer/expr';
import type { RoutingData } from './data';
import type {
  FilterTraceEntry,
  JsonValue,
  QueueFinding,
  Reason,
  RoutingReport,
  TargetStatus,
  TargetTraceEntry,
  Verdict,
  WorkerCell,
  WorkerRow,
} from './types';

export class ReportError extends Error {
  constructor(
    message: string,
    readonly code: 'cannot_explain' | 'task_not_found' = 'cannot_explain',
  ) {
    super(message);
  }
}

export interface RawTarget {
  queue?: string;
  expression?: string;
  skip_if?: string;
  timeout?: number;
}
export interface RawFilter {
  filter_friendly_name?: string;
  expression?: string;
  targets?: RawTarget[];
}
export interface RawConfig {
  task_routing?: { filters?: RawFilter[]; default_filter?: RawTarget };
}

type Parsed = { ast: Ast } | { error: string };
export const tryParse = (expr: string): Parsed => {
  try {
    return { ast: parse(expr) };
  } catch (e) {
    return { error: e instanceof ParseError ? e.message : String(e) };
  }
};

/** What TaskRouter exposes on every worker besides its attributes. */
export const workerContext = (w: RoutingData['workers'][number]): Record<string, Value> => ({
  ...(w.attributes as Record<string, Value>),
  sid: w.sid,
  friendly_name: w.friendlyName,
  activity_sid: w.activitySid,
  activity_name: w.activityName,
});

export interface Step {
  /** The filter this step belongs to; null for the default filter. */
  filterIndex: number | null;
  filterName: string | null;
  /** Last step of its filter: a timeout here cancels the task, only a skip goes further. */
  last: boolean;
  queueSid: string;
  queueName: string;
  queueTargetWorkers: string;
  targetExpression: string | null;
  skipIf: string | null;
  timeout: number | null;
}

export interface WorkerStepEval {
  queueMatch: boolean;
  queueClauses: string[];
  targetMatch: boolean;
  targetClauses: string[];
  activityAvailable: boolean;
}

export interface Analysis {
  filterTrace: FilterTraceEntry[];
  steps: Step[];
  /** evals[workerIndex][stepIndex] */
  evals: WorkerStepEval[][];
  warnings: string[];
}

interface Answer {
  match: boolean;
  clauses: string[];
}
const MATCH: Answer = { match: true, clauses: [] };

/**
 * Remembers which workers match a rule, for requests that look at many tasks: most tasks share the
 * same queues and ask for the same things. Make one per request, never longer: it does not notice
 * when a worker changes.
 */
export class RuleCache {
  private readonly contexts: Record<string, Value>[];
  private readonly known = new Map<string, { answers: Answer[]; error: string | null }>();

  constructor(
    readonly workers: RoutingData['workers'],
    /** Leave out why a worker does not match. Writing that down takes most of the time. */
    private readonly brief: boolean,
  ) {
    this.contexts = workers.map(workerContext);
  }

  /** One answer per worker, in order; null if there is no rule. */
  check(
    rule: string | null,
    bareScope: 'worker' | 'strict',
    task: Record<string, Value> = {},
  ): { answers: Answer[]; error: string | null } | null {
    if (!rule) return null;
    const parsed = tryParse(rule);
    let read: unknown = null;
    if (!('error' in parsed)) {
      const ids: Path[] = [];
      collectIdentifiers(parsed.ast, ids);
      const paths = ids.filter((p) => p[0] === 'task').map((p) => p.slice(1));
      // `task` on its own is not an attribute, but keep it apart anyway.
      read = paths.some((p) => p.length === 0)
        ? task
        : pickPaths(task as Record<string, JsonValue>, paths);
    }
    const key = JSON.stringify([bareScope, rule, read]);
    let found = this.known.get(key);
    if (!found) {
      if ('error' in parsed) {
        const no = { match: false, clauses: [`cannot parse: ${parsed.error}`] };
        found = { answers: this.contexts.map(() => no), error: parsed.error };
      } else {
        const answers = this.contexts.map((worker): Answer => {
          const r = evaluate(parsed.ast, { bareScope, task, worker });
          return { match: r.result, clauses: this.brief ? [] : explainFailure(r.trace) };
        });
        found = { answers, error: null };
      }
      this.known.set(key, found);
    }
    return found;
  }
}

export function analyse(data: RoutingData, opts: { rules?: RuleCache } = {}): Analysis {
  const warnings: string[] = [];
  const config = data.workflow.configuration as RawConfig;
  const routing = config?.task_routing;
  if (!routing) throw new ReportError('The workflow configuration has no task_routing section.');

  // --- Filters: the first whose expression is true wins, otherwise default_filter. ---
  const taskCtx: EvalContext = {
    bareScope: 'task',
    task: data.task.attributes as Record<string, Value>,
  };
  const filterTrace: FilterTraceEntry[] = [];
  let winner: number | null = null;
  (routing.filters ?? []).forEach((f, i) => {
    const expression = f.expression ?? '';
    const parsed = tryParse(expression);
    let matched = false;
    let failingClauses: string[] = [];
    let parseError: string | null = null;
    if ('error' in parsed) {
      parseError = parsed.error;
    } else {
      const r = evaluate(parsed.ast, taskCtx);
      matched = r.result;
      failingClauses = explainFailure(r.trace);
    }
    if (matched && winner === null) winner = i;
    filterTrace.push({
      kind: 'filter',
      index: i,
      friendlyName: f.filter_friendly_name ?? null,
      expression,
      matched,
      winner: false,
      fallback: false,
      failingClauses,
      parseError,
    });
  });
  const hasDefault = routing.default_filter !== undefined;
  filterTrace.push({
    kind: 'default',
    index: null,
    friendlyName: 'default_filter',
    expression: null,
    matched: winner === null,
    winner: false,
    fallback: false,
    failingClauses: [],
    parseError: null,
  });
  const winnerEntry = winner === null ? filterTrace[filterTrace.length - 1] : filterTrace[winner];
  if (winnerEntry) winnerEntry.winner = true;

  // --- The steps the task can go through. Starts with the winning filter. OBSERVED on live
  // TaskRouter on 2026-12-22: if the LAST step of a filter is skipped, the task goes on to the next
  // filter that matches, and finally to the default filter. If the last step times out the task is
  // canceled, although the docs say a timeout moves it to the next matching filter too:
  // https://www.twilio.com/docs/taskrouter/workflow-configuration ("Evaluation")
  const chain: { index: number | null; targets: RawTarget[] }[] = [];
  const canFallThrough = (): boolean =>
    chain.length === 0 || Boolean(chain[chain.length - 1]?.targets.at(-1)?.skip_if);
  filterTrace.forEach((f, i) => {
    if (f.kind !== 'filter' || !f.matched || !canFallThrough()) return;
    f.fallback = chain.length > 0;
    chain.push({ index: i, targets: (routing.filters ?? [])[i]?.targets ?? [] });
  });
  if (hasDefault && canFallThrough()) {
    (filterTrace[filterTrace.length - 1] as FilterTraceEntry).fallback = chain.length > 0;
    chain.push({ index: null, targets: [routing.default_filter as RawTarget] });
  }
  if (!chain[0]?.targets.length) warnings.push('The matching filter has no targets.');
  const queuesBySid = new Map(data.queues.map((q) => [q.sid, q]));
  const steps: Step[] = [];
  let inherited = '';
  for (const { t, i, index, targets } of chain.flatMap((c) =>
    c.targets.map((t, i) => ({ ...c, t, i })),
  )) {
    const queueSid = t.queue ?? (i > 0 ? inherited : ''); // inherited within a filter only
    inherited = queueSid;
    const q = queuesBySid.get(queueSid);
    if (!q)
      warnings.push(`Queue ${queueSid || '(none)'} referenced by the workflow was not found.`);
    steps.push({
      filterIndex: index,
      filterName: index === null ? null : (filterTrace[index]?.friendlyName ?? null),
      last: i === targets.length - 1,
      queueSid,
      queueName: q?.friendlyName ?? queueSid,
      queueTargetWorkers: q?.targetWorkers ?? '',
      targetExpression: t.expression ?? null,
      skipIf: t.skip_if ?? null,
      timeout: typeof t.timeout === 'number' ? t.timeout : null,
    });
  }

  // --- Per worker, per step: queue expression, target expression, activity. ---
  const activityAvailable = new Map(data.activities.map((a) => [a.sid, a.available]));
  const rules = opts.rules ?? new RuleCache(data.workers, false);
  if (rules.workers !== data.workers) throw new Error('This RuleCache is for other workers.');
  const task = data.task.attributes as Record<string, Value>;
  // No target_workers means every worker (TaskRouter default 1==1), and so does no expression.
  const queueRules = steps.map((s) => rules.check(s.queueTargetWorkers, 'worker'));
  const targetRules = steps.map((s) => rules.check(s.targetExpression, 'strict', task));
  steps.forEach((s, i) => {
    const q = queueRules[i]?.error;
    const t = targetRules[i]?.error;
    if (q) warnings.push(`Queue ${s.queueName} target_workers: ${q}`);
    if (t) warnings.push(`Step ${i + 1} expression: ${t}`);
  });
  const evals = data.workers.map((w, wi) =>
    steps.map((_s, i): WorkerStepEval => {
      const queue = queueRules[i]?.answers[wi] ?? MATCH;
      const target = targetRules[i]?.answers[wi] ?? MATCH;
      return {
        queueMatch: queue.match,
        queueClauses: queue.clauses,
        targetMatch: target.match,
        targetClauses: target.clauses,
        activityAvailable: activityAvailable.get(w.activitySid) ?? false,
      };
    }),
  );

  return { filterTrace, steps, evals, warnings };
}

/**
 * Workers whose capacity on the task's channel is worth looking up: they pass the queue and
 * target expressions and are in an available activity for at least one step. Everyone else is
 * already ineligible, so the per-worker channel call is skipped (keeps 500 workers fast).
 */
export function selectChannelCandidates(
  data: Omit<RoutingData, 'workerChannels'>,
  opts: { rules?: RuleCache } = {},
): string[] {
  const a = analyse({ ...data, workerChannels: {} }, opts);
  return data.workers
    .filter((_w, wi) =>
      (a.evals[wi] ?? []).some((e) => e.queueMatch && e.targetMatch && e.activityAvailable),
    )
    .map((w) => w.sid);
}

export function buildReport(
  data: RoutingData,
  now: Date = new Date(),
  opts: { rules?: RuleCache } = {},
): RoutingReport {
  const a = analyse(data, opts);
  const { steps, evals } = a;
  const warnings = [...a.warnings];
  const channel = data.task.channel;

  // --- Worker matrix ---
  const cellFor = (wi: number, si: number): WorkerCell => {
    const w = data.workers[wi] as RoutingData['workers'][number];
    const e = (evals[wi] as WorkerStepEval[])[si] as WorkerStepEval;
    const reasons: Reason[] = [];
    if (!e.queueMatch)
      reasons.push({ code: 'expression_failed', scope: 'queue', clauses: e.queueClauses });
    if (!e.targetMatch)
      reasons.push({ code: 'expression_failed', scope: 'target', clauses: e.targetClauses });
    if (!e.activityAvailable)
      reasons.push({ code: 'activity_unavailable', activityName: w.activityName });
    if (w.sid in data.workerChannels) {
      const ch = data.workerChannels[w.sid];
      if (ch === null || ch === undefined || !ch.available) {
        reasons.push({ code: 'channel_unavailable', channel });
      } else if (ch.assigned >= ch.configured) {
        reasons.push({
          code: 'no_capacity',
          channel,
          assigned: ch.assigned,
          configured: ch.configured,
        });
      }
    } else if (e.queueMatch && e.targetMatch && e.activityAvailable) {
      warnings.push(`Capacity for worker ${w.friendlyName} on ${channel} was not looked up.`);
      reasons.push({ code: 'channel_unavailable', channel });
    }
    return { eligible: reasons.length === 0, reasons };
  };
  const cells = data.workers.map((_w, wi) => steps.map((_s, si) => cellFor(wi, si)));
  const anyEligible = steps.map((_s, si) => cells.some((row) => row[si]?.eligible));

  // --- skip_if: workers.* counts are over the queue's matching workers (UNVERIFIED: the docs
  // say "available" counts workers in the Available activity; we count available=true activities).
  // https://www.twilio.com/docs/taskrouter/worker-presence
  const skipIfResult = steps.map((s, si): boolean | null => {
    if (!s.skipIf) return null;
    const parsed = tryParse(s.skipIf);
    if ('error' in parsed) {
      warnings.push(`Step ${si + 1} skip_if: ${parsed.error}`);
      return null;
    }
    const counts: Record<string, number> = { available: 0, unavailable: 0 };
    data.workers.forEach((w, wi) => {
      if (!(evals[wi] as WorkerStepEval[])[si]?.queueMatch) return;
      const isAvail = (evals[wi] as WorkerStepEval[])[si]?.activityAvailable ?? false;
      counts[isAvail ? 'available' : 'unavailable'] =
        (counts[isAvail ? 'available' : 'unavailable'] ?? 0) + 1;
      counts[w.activitySid] = (counts[w.activitySid] ?? 0) + 1;
    });
    return evaluate(parsed.ast, {
      bareScope: 'strict',
      task: data.task.attributes as Record<string, Value>,
      workers: counts,
    }).result;
  });
  // A step is skipped only if skip_if is true AND nobody could be reserved immediately.
  const skipped = steps.map((_s, si) => skipIfResult[si] === true && !anyEligible[si]);

  // --- Which step is the task on? Walk the cumulative timeouts, then trust TaskRouter's queue. ---
  const start: number[] = [];
  const end: (number | null)[] = [];
  let t = 0;
  let current: number | null = null;
  let canceledAt: number | null = null; // the last step of its filter that timed out
  steps.forEach((s, i) => {
    start.push(t);
    if (skipped[i] && current === null && canceledAt === null) {
      end.push(t);
      return;
    }
    const e = s.timeout === null ? null : t + s.timeout;
    end.push(e);
    if (current === null && canceledAt === null) {
      if (e === null || data.task.ageSeconds < e) current = i;
      else if (s.last) canceledAt = i;
    }
    if (e !== null) t = e;
  });
  const actualQueue = data.task.queueSid;
  const pending =
    data.task.assignmentStatus === 'pending' || data.task.assignmentStatus === 'reserved';
  if (pending && actualQueue) {
    const cur = current as number | null;
    if (cur === null || steps[cur]?.queueSid !== actualQueue) {
      const idx = steps.findIndex(
        (s, i) => s.queueSid === actualQueue && !(skipped[i] && (cur === null || i < cur)),
      );
      if (idx >= 0) {
        warnings.push(
          `TaskRouter reports the task in queue ${data.task.queueName ?? actualQueue}; using step ${idx + 1} (the time-based estimate differed).`,
        );
        current = idx;
      } else {
        warnings.push(
          `TaskRouter reports the task in queue ${data.task.queueName ?? actualQueue}, which is not a step of a matching filter. The workflow may have changed since the task was created.`,
        );
      }
    }
  }
  if (pending && current === null && steps.length > 0) {
    warnings.push(
      'The task has outlived every step timeout; TaskRouter cancels tasks that run out of steps.',
    );
  }
  const cur = current as number | null;
  const statusOf = (i: number): TargetStatus => {
    if (cur !== null && i === cur) return 'current';
    if (cur !== null && i > cur) return 'upcoming';
    if (cur === null && canceledAt !== null && i > canceledAt) return 'upcoming';
    return skipped[i] ? 'skipped' : 'passed';
  };

  const targetTrace: TargetTraceEntry[] = steps.map((s, i) => ({
    index: i,
    filterIndex: s.filterIndex,
    filterName: s.filterName,
    lastOfFilter: s.last,
    queueSid: s.queueSid,
    queueName: s.queueName,
    queueTargetWorkers: s.queueTargetWorkers,
    targetExpression: s.targetExpression,
    combinedExpression: s.targetExpression
      ? `(${s.queueTargetWorkers || '1==1'}) AND (${s.targetExpression})`
      : s.queueTargetWorkers || '1==1',
    skipIf: s.skipIf,
    skipIfResult: skipIfResult[i] ?? null,
    timeoutSeconds: s.timeout,
    startsAtSeconds: start[i] ?? 0,
    endsAtSeconds: end[i] ?? null,
    status: statusOf(i),
  }));

  // --- Queue findings ---
  const seen = new Set<string>();
  const queues: QueueFinding[] = [];
  steps.forEach((s, si) => {
    if (seen.has(s.queueSid)) return;
    seen.add(s.queueSid);
    const q = data.queues.find((x) => x.sid === s.queueSid);
    const matching = data.workers.filter(
      (_w, wi) => (evals[wi] as WorkerStepEval[])[si]?.queueMatch,
    );
    const availableMatching = matching.filter((w) => activityAvailable(data, w.activitySid));
    const problems: string[] = [];
    if (matching.length === 0) {
      problems.push(
        `No worker in the workspace matches this queue's target_workers (${s.queueTargetWorkers || '1==1'}).`,
      );
    }
    const known = availableMatching.filter((w) => w.sid in data.workerChannels);
    if (
      known.length > 0 &&
      known.every((w) => {
        const ch = data.workerChannels[w.sid];
        return ch === null || ch === undefined || !ch.available || ch.configured === 0;
      })
    ) {
      problems.push(
        `No available matching worker is set up to take ${channel} tasks (channel mismatch).`,
      );
    }
    let position: number | null = null;
    let tasksAhead: number | null = null;
    if (actualQueue === s.queueSid && pending) {
      const me = data.task;
      const lifo = q?.taskOrder === 'LIFO';
      tasksAhead = data.pendingTasks.filter((p) => {
        if (p.sid === me.sid) return false;
        if (p.priority !== me.priority) return p.priority > me.priority;
        return lifo ? p.dateCreated > me.dateCreated : p.dateCreated < me.dateCreated;
      }).length;
      position = tasksAhead + 1;
      if (tasksAhead > 0)
        problems.push(
          `${tasksAhead} older task${tasksAhead === 1 ? ' is' : 's are'} ahead of this one in the queue.`,
        );
    }
    queues.push({
      queueSid: s.queueSid,
      name: s.queueName,
      maxReservedWorkers: q?.maxReservedWorkers ?? 1,
      matchingWorkers: matching.length,
      availableMatchingWorkers: availableMatching.length,
      position,
      tasksAhead,
      problems,
    });
  });

  // --- Worker rows with only the referenced attributes ---
  const refs = referencedPaths(data, a);
  const names = (paths: Path[]) => [...new Set(paths.map(attributeName).filter(Boolean))].sort();
  const workers: WorkerRow[] = data.workers.map((w, wi) => ({
    sid: w.sid,
    friendlyName: w.friendlyName,
    activityName: w.activityName,
    attributes: pickPaths(w.attributes, refs.worker),
    cells: cells[wi] ?? [],
  }));

  return {
    generatedAt: now.toISOString(),
    task: {
      sid: data.task.sid,
      assignmentStatus: data.task.assignmentStatus,
      channel,
      ageSeconds: data.task.ageSeconds,
      priority: data.task.priority,
      queueSid: data.task.queueSid,
      queueName: data.task.queueName,
      attributes: pickPaths(data.task.attributes, refs.task),
    },
    workflow: { sid: data.workflow.sid, friendlyName: data.workflow.friendlyName },
    filterTrace: a.filterTrace,
    targetTrace,
    currentTargetIndex: cur,
    workers,
    activities: data.activities,
    attributeNames: { worker: names(refs.worker), task: names(refs.task) },
    queues,
    verdict: buildVerdict(data, targetTrace, workers, queues, cur),
    warnings,
  };
}

const activityAvailable = (data: RoutingData, sid: string): boolean =>
  data.activities.find((a) => a.sid === sid)?.available ?? false;

// ---------------------------------------------------------------------------------------------
// Verdict

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function buildVerdict(
  data: RoutingData,
  targets: TargetTraceEntry[],
  workers: WorkerRow[],
  queues: QueueFinding[],
  cur: number | null,
): Verdict {
  const status = data.task.assignmentStatus;
  if (status !== 'pending' && status !== 'reserved') {
    return {
      targetIndex: cur,
      eligibleWorkers: 0,
      summary: `This task is ${status}; nothing is waiting to be routed. The traces show how it would route now.`,
    };
  }
  if (cur === null) {
    return {
      targetIndex: null,
      eligibleWorkers: 0,
      summary:
        'The task has no active routing step: it has run past every step timeout in its workflow.',
    };
  }
  const target = targets[cur] as TargetTraceEntry;
  const channel = data.task.channel;
  const rows = workers.map((w) => w.cells[cur] as WorkerCell);
  const eligible = rows.filter((c) => c.eligible).length;
  const passesExpr = (c: WorkerCell) => !c.reasons.some((r) => r.code === 'expression_failed');
  const matched = rows.filter(passesExpr);

  const parts: string[] = [];
  const byActivity = new Map<string, number>();
  let capacity = 0;
  let chanUnavailable = 0;
  for (const c of matched) {
    const act = c.reasons.find((r) => r.code === 'activity_unavailable');
    if (act && act.code === 'activity_unavailable') {
      byActivity.set(act.activityName, (byActivity.get(act.activityName) ?? 0) + 1);
    } else if (c.reasons.some((r) => r.code === 'no_capacity')) capacity++;
    else if (c.reasons.some((r) => r.code === 'channel_unavailable')) chanUnavailable++;
  }
  for (const [name, n] of byActivity)
    parts.push(
      `${n} ${n === 1 ? 'matches' : 'match'} the expression but ${n === 1 ? 'is' : 'are'} ${name}`,
    );
  if (capacity) parts.push(`${capacity} ${capacity === 1 ? 'is' : 'are'} at ${channel} capacity`);
  if (chanUnavailable)
    parts.push(
      `${chanUnavailable} ${chanUnavailable === 1 ? 'has' : 'have'} the ${channel} channel unavailable`,
    );

  let summary = `${plural(eligible, 'worker can', 'workers can')} take this task`;
  summary += eligible === 0 ? ` right now (step ${cur + 1}, queue ${target.queueName}).` : `.`;
  if (eligible === 0) {
    if (matched.length === 0) {
      summary += ` None of the ${workers.length} workers matches the expression ${target.combinedExpression}.`;
    } else if (parts.length > 0) {
      summary += ` ${parts.join('; ')}.`;
    }
  }
  if (status === 'reserved')
    summary += ' It is being offered to a worker, who has not answered yet.';
  const q = queues.find((x) => x.queueSid === target.queueSid);
  if (q?.position && q.tasksAhead) {
    summary += ` The task is #${q.position} in the queue (${plural(q.tasksAhead, 'task is', 'tasks are')} ahead).`;
  }
  const skippedBefore = targets.filter((t, i) => i < cur && t.status === 'skipped');
  if (skippedBefore.length > 0) {
    summary += ` ${skippedBefore.map((t) => `Step ${t.index + 1} (${t.queueName}) was skipped by skip_if`).join('; ')}.`;
  }
  return { targetIndex: cur, eligibleWorkers: eligible, summary };
}

// ---------------------------------------------------------------------------------------------
// Privacy: only attributes referenced by the expressions leave the Function.

export type Path = (string | number)[];

export function collectIdentifiers(ast: Ast, out: Path[]): void {
  switch (ast.type) {
    case 'identifier':
      out.push(ast.path);
      break;
    case 'logical':
    case 'compare':
      collectIdentifiers(ast.left, out);
      collectIdentifiers(ast.right, out);
      break;
    case 'truthy':
      collectIdentifiers(ast.operand, out);
      break;
    case 'array':
      ast.elements.forEach((e) => collectIdentifiers(e, out));
      break;
    case 'literal':
      break;
  }
}

/** Paths into worker / task attributes that the expressions read. */
function referencedPaths(data: RoutingData, a: Analysis): { worker: Path[]; task: Path[] } {
  const worker: Path[] = [];
  const task: Path[] = [];
  const add = (expr: string | null | undefined, bare: 'task' | 'worker' | 'strict') => {
    if (!expr) return;
    const p = tryParse(expr);
    if ('error' in p) return;
    const ids: Path[] = [];
    collectIdentifiers(p.ast, ids);
    for (const id of ids) {
      const [head, ...rest] = id;
      if (head === 'worker') worker.push(rest);
      else if (head === 'task') task.push(rest);
      else if (head === 'workers') continue;
      else if (bare === 'worker') worker.push(id);
      else if (bare === 'task') task.push(id);
    }
  };
  const config = data.workflow.configuration as RawConfig;
  (config.task_routing?.filters ?? []).forEach((f) => add(f.expression, 'task'));
  for (const s of a.steps) {
    add(s.queueTargetWorkers, 'worker');
    add(s.targetExpression, 'strict');
  }
  return { worker, task };
}

/** `contact.region` for a path, cut at the first array index. */
function attributeName(path: Path): string {
  const end = path.findIndex((s) => typeof s === 'number');
  return (end < 0 ? path : path.slice(0, end)).join('.');
}

/** Copies only the given paths (cut at the first array index) out of an attribute object. */
export function pickPaths(
  source: Record<string, JsonValue>,
  paths: Path[],
): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  for (const full of paths) {
    const path: string[] = [];
    for (const seg of full) {
      if (typeof seg === 'number') break;
      path.push(seg);
    }
    if (path.length === 0) continue;
    let src: JsonValue | undefined = source;
    for (const seg of path) {
      if (src === null || typeof src !== 'object' || Array.isArray(src)) {
        src = undefined;
        break;
      }
      src = Object.prototype.hasOwnProperty.call(src, seg) ? src[seg] : undefined;
    }
    if (src === undefined) continue;
    let dst: Record<string, JsonValue> = out;
    path.slice(0, -1).forEach((seg) => {
      const next = dst[seg];
      if (next === undefined || next === null || typeof next !== 'object' || Array.isArray(next)) {
        dst[seg] = {};
      }
      dst = dst[seg] as Record<string, JsonValue>;
    });
    dst[path[path.length - 1] as string] = src;
  }
  return out;
}
