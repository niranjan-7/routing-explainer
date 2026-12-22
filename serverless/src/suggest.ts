import { evaluate, parse, type Ast, type TraceNode } from '@routing-explainer/expr';
import type { RoutingData } from './data';
import { buildReport, selectChannelCandidates, workerContext, type Path } from './report';
import type { JsonValue, SuggestedFix, SuggestResponse, WorkerChange } from './types';
import { whatIf, withAttributes } from './whatif';

/**
 * Small changes to ONE worker that would let that worker take the task. Every fix is run through
 * "what if" before it is returned, so a wrong guess here is dropped, never shown. Suggests only:
 * nothing is written to TaskRouter.
 */

const MAX_FIXES = 5;
/** So that ten Offline workers don't hide a different kind of fix. */
const MAX_PER_KIND = 3;
/** Workers whose capacity is looked up for this, on top of the report's own lookups. */
const MAX_LOOKUPS = 20;
const MAX_ATTRIBUTES = 2;
const MAX_STATES = 16;
/** TaskRouter sets these itself: they are not attributes anyone can edit. */
const BUILT_IN = new Set(['sid', 'friendly_name', 'activity_sid', 'activity_name']);

type Unchannelled = Omit<RoutingData, 'workerChannels'>;
type Worker = RoutingData['workers'][number];
type Bare = 'worker' | 'strict';
interface State {
  attributes: Worker['attributes'];
  changed: Record<string, JsonValue>;
}

/** Name of the worker attribute an operand reads, if it is one that can be changed. */
function editable(ast: Ast, bare: Bare): string | null {
  if (ast.type !== 'identifier') return null;
  let path: Path = ast.path;
  if (path[0] === 'worker') path = path.slice(1);
  else if (path[0] === 'task' || path[0] === 'workers' || bare === 'strict') return null;
  if (path.length === 0 || path.some((s) => typeof s === 'number')) return null;
  return BUILT_IN.has(String(path[0])) ? null : path.join('.');
}

const isScalar = (v: JsonValue): v is string | number | boolean =>
  v !== null && typeof v !== 'object';

/** The value that makes `attribute op other` true, or undefined if there is no obvious one. */
function valueFor(op: string, now: JsonValue, other: JsonValue): JsonValue | undefined {
  const n = typeof other === 'string' && other.trim() !== '' ? Number(other) : other;
  switch (op) {
    case '==':
      return isScalar(other) ? other : undefined;
    case 'HAS':
      if (!isScalar(other)) return undefined;
      return now === null ? [other] : Array.isArray(now) ? [...now, other] : undefined;
    case 'IN':
      return Array.isArray(other) ? other.find(isScalar) : undefined;
    case '>=':
    case '<=':
      return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
    case '>':
      return typeof n === 'number' && Number.isFinite(n) ? n + 1 : undefined;
    case '<':
      return typeof n === 'number' && Number.isFinite(n) ? n - 1 : undefined;
    default:
      return undefined;
  }
}
/** `a op b` read from b's side. */
const MIRROR: Record<string, string> = {
  '==': '==',
  IN: 'HAS',
  HAS: 'IN',
  '>=': '<=',
  '<=': '>=',
  '>': '<',
  '<': '>',
};

/** Ways to change the worker's attributes so that the expression is probably true. */
function repair(ast: Ast, bare: Bare, data: Unchannelled, worker: Worker, s: State): State[] {
  const { result, trace } = evaluate(ast, {
    bareScope: bare,
    task: data.task.attributes,
    worker: workerContext({ ...worker, attributes: s.attributes }),
  });
  if (result) return [s];
  const again = (a: Ast, state: State) => repair(a, bare, data, worker, state);
  const set = (name: string, value: JsonValue): State => ({
    attributes: withAttributes(s.attributes, { [name]: value }),
    changed: { ...s.changed, [name]: value },
  });
  if (ast.type === 'logical') {
    const out =
      ast.op === 'AND'
        ? again(ast.left, s).flatMap((l) => again(ast.right, l))
        : [...again(ast.left, s), ...again(ast.right, s)];
    return out.slice(0, MAX_STATES);
  }
  if (ast.type === 'truthy') {
    const name = editable(ast.operand, bare);
    return name ? [set(name, true)] : [];
  }
  if (ast.type !== 'compare') return [];
  const [l, r] = trace.children as [TraceNode, TraceNode];
  const out: State[] = [];
  const attempt = (side: Ast, op: string | undefined, now: JsonValue, other: JsonValue): void => {
    const name = editable(side, bare);
    const value = name && op ? valueFor(op, now, other) : undefined;
    if (name && value !== undefined) out.push(set(name, value));
  };
  attempt(ast.left, ast.op, l.value, r.value);
  attempt(ast.right, MIRROR[ast.op], r.value, l.value);
  return out;
}

const parsed = (text: string | null): Ast | null => {
  try {
    return text ? parse(text) : null;
  } catch {
    return null;
  }
};

interface Proposal {
  worker: Worker;
  change: WorkerChange;
  /** Lower is easier: asking someone to go available beats changing what they are skilled in. */
  cost: number;
}

function propose(data: RoutingData, looked: (sid: string) => boolean): Proposal[] {
  const report = buildReport(data);
  const index = report.currentTargetIndex;
  const step = index === null ? undefined : report.targetTrace[index];
  if (index === null || !step) return [];
  const go =
    data.activities.find((a) => a.available && a.friendlyName === 'Available') ??
    data.activities.find((a) => a.available);
  const queue = parsed(step.queueTargetWorkers);
  const target = parsed(step.targetExpression);

  const out: Proposal[] = [];
  data.workers.forEach((worker, i) => {
    const cell = report.workers[i]?.cells[index];
    if (!cell || cell.eligible) return;
    const change: WorkerChange = {};
    let cost = 0;
    if (cell.reasons.some((r) => r.code === 'expression_failed')) {
      let states: State[] = [{ attributes: worker.attributes, changed: {} }];
      if (queue) states = states.flatMap((s) => repair(queue, 'worker', data, worker, s));
      if (target) states = states.flatMap((s) => repair(target, 'strict', data, worker, s));
      const size = (s: State) => Object.keys(s.changed).length;
      const best = states.sort((a, b) => size(a) - size(b))[0];
      if (!best || size(best) === 0 || size(best) > MAX_ATTRIBUTES) return;
      change.attributes = best.changed;
      cost += 10 * size(best); // more than all other changes together
    }
    if (cell.reasons.some((r) => r.code === 'activity_unavailable')) {
      if (!go) return;
      change.activitySid = go.sid;
      cost += 1;
    }
    if (looked(worker.sid)) {
      const ch = data.workerChannels[worker.sid];
      if (!ch?.available) {
        change.channelAvailable = true;
        cost += 2;
      }
      if (!ch || ch.assigned >= ch.configured) {
        change.capacity = (ch?.assigned ?? 0) + 1;
        cost += 2;
      }
    }
    out.push({ worker, change, cost });
  });
  return out.sort(
    (a, b) => a.cost - b.cost || a.worker.friendlyName.localeCompare(b.worker.friendlyName),
  );
}

const attributeCount = (c: WorkerChange): number => Object.keys(c.attributes ?? {}).length;
const kindOf = (c: WorkerChange): string => Object.keys(c).sort().join();

function limitPerKind(all: Proposal[], max: number): Proposal[] {
  const seen = new Map<string, number>();
  return all.filter((p) => {
    const n = (seen.get(kindOf(p.change)) ?? 0) + 1;
    seen.set(kindOf(p.change), n);
    return n <= max;
  });
}

/** Workers whose capacity is needed to suggest fixes. */
export function suggestCandidates(data: Unchannelled): string[] {
  const proposals = propose({ ...data, workerChannels: {} }, () => false);
  const extra = limitPerKind(proposals, MAX_LOOKUPS / 2).slice(0, MAX_LOOKUPS);
  return [...new Set([...selectChannelCandidates(data), ...extra.map((p) => p.worker.sid)])];
}

/** `data` must hold the capacity of everyone in `suggestCandidates`. */
export function suggest(data: RoutingData, now: Date = new Date()): SuggestResponse {
  const answer = (fixes: SuggestedFix[], note: string | null): SuggestResponse => ({
    generatedAt: now.toISOString(),
    fixes,
    note,
  });
  const report = buildReport(data, now);
  if (!['pending', 'reserved'].includes(data.task.assignmentStatus))
    return answer([], `This task is ${data.task.assignmentStatus}, so there is nothing to fix.`);
  if (report.currentTargetIndex === null)
    return answer([], 'The task has no routing step left, so no change to a worker can help.');
  if (report.verdict.eligibleWorkers > 0)
    return answer([], 'A worker can already take this task, so nothing needs fixing.');

  const looked = (sid: string): boolean => sid in data.workerChannels;
  const proposals = limitPerKind(
    propose(data, looked).filter((p) => looked(p.worker.sid)),
    MAX_PER_KIND * 2,
  );
  const fixes: SuggestedFix[] = [];
  const kinds = new Map<string, number>();
  for (const { worker, change } of proposals) {
    if (fixes.length === MAX_FIXES) break;
    // Nobody should be given a skill if someone only has to go available.
    const first = fixes[0];
    if (first && attributeCount(change) > attributeCount(first.change)) break;
    const kind = kindOf(change);
    if ((kinds.get(kind) ?? 0) >= MAX_PER_KIND) continue;
    const { after } = whatIf(data, { workers: { [worker.sid]: change } }, now);
    const row = after.workers.find((w) => w.sid === worker.sid);
    if (after.currentTargetIndex === null || !row?.cells[after.currentTargetIndex]?.eligible)
      continue;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    fixes.push({ workerSid: worker.sid, workerName: worker.friendlyName, change });
  }
  return answer(
    fixes,
    fixes.length > 0
      ? null
      : 'No small change to one worker would help. The rules themselves may need a change: see Workflow health.',
  );
}
