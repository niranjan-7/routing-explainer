import { evaluate, type Ast, type CompareNode, type Value } from '@routing-explainer/expr';
import type { LintData } from './data';
import { both, conjunctions, implies, impossible, type BareScope } from './logic';
import { tryParse, workerContext, type Path, type RawConfig, type RawTarget } from './report';
import type { JsonValue, LintFinding, LintReport } from './types';

/**
 * Finds problems in workflows and queues before a task gets stuck on them. Pure: no Twilio calls.
 * Findings marked `certain` follow from the configuration as it is now; `possible` ones are
 * guesses. Rules about flow come from
 * https://www.twilio.com/docs/taskrouter/workflow-configuration ("Evaluation"):
 *  - a later step is only reached through a timeout or skip_if on the step before it.
 * One rule there is wrong. OBSERVED on live TaskRouter on 2026-12-22: a task that times out of a
 * filter's last step is canceled; only skip_if on that step leads to the next matching filter. So a
 * filter covered by an earlier one is useless unless that one ends in a step with skip_if.
 */

const SEVERITY = { error: 0, warning: 1, info: 2 } as const;
/** https://www.twilio.com/docs/taskrouter/expression-syntax: usable besides worker attributes. */
const WORKER_FIELDS = new Set(['sid', 'friendly_name', 'activity_sid', 'activity_name']);

type Workflow = NonNullable<LintFinding['workflow']>;
interface Step extends RawTarget {
  queueSid: string;
}

export function lint(data: LintData, now: Date = new Date()): LintReport {
  const findings: LintFinding[] = [];
  const queues = new Map(data.queues.map((q) => [q.sid, q]));
  const workers = data.workers.map(workerContext);
  const workerNames = attributeNames(workers);
  const taskNames = attributeNames(data.taskAttributes as Record<string, Value>[]);
  const used = new Set<string>();

  const matching = (sid: string): Record<string, Value>[] | null => {
    const text = queues.get(sid)?.targetWorkers;
    if (!text) return queues.has(sid) ? workers : null; // no target_workers means every worker
    const p = tryParse(text);
    return 'error' in p
      ? null
      : workers.filter((worker) => evaluate(p.ast, { bareScope: 'worker', worker }).result);
  };

  /** Checks shared by queue and step expressions: do the worker attributes and values exist? */
  const checkWorkerSide = (
    ast: Ast,
    bare: BareScope,
    at: Pick<LintFinding, 'workflow' | 'location' | 'expression'>,
  ): void => {
    if (workers.length === 0) return;
    for (const path of unique(paths(ast, 'worker', bare))) {
      if (WORKER_FIELDS.has(String(path[0]))) continue;
      const name = dotted(path);
      if (workerNames.has(name)) continue;
      const near = closest(name, workerNames);
      findings.push({
        ...at,
        rule: 'unknown_worker_attribute',
        severity: 'warning',
        certainty: 'possible',
        message: `No worker has the attribute "${name}".`,
        hint: near
          ? `Did you mean "${near}"?`
          : 'Add it to the workers who need it, or fix the name.',
      });
    }
    for (const { path, value } of comparedText(ast, bare)) {
      const held = new Set(workers.flatMap((w) => textValues(walk(w, path))));
      const near = held.has(value) ? null : closest(value, held);
      if (!near) continue;
      findings.push({
        ...at,
        rule: 'unknown_worker_value',
        severity: 'warning',
        certainty: 'possible',
        message: `No worker has "${value}" in "${dotted(path)}".`,
        hint: `Did you mean "${near}"? Values are case-sensitive.`,
      });
    }
  };

  for (const wf of data.workflows) {
    lintWorkflow({ sid: wf.sid, friendlyName: wf.friendlyName }, wf.configuration);
  }
  for (const q of data.queues) lintQueue(q);

  findings.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]); // stable
  return {
    generatedAt: now.toISOString(),
    workflowCount: data.workflows.length,
    queueCount: data.queues.length,
    workerCount: data.workers.length,
    taskSampleCount: data.taskAttributes.length,
    findings,
  };

  function lintQueue(q: LintData['queues'][number]): void {
    const at = {
      workflow: null,
      location: `Queue "${q.friendlyName}"`,
      expression: q.targetWorkers || null,
    };
    if (!q.targetWorkers) return;
    const p = tryParse(q.targetWorkers);
    if ('error' in p) {
      findings.push(broken(at, p.error));
      return;
    }
    if (workers.length > 0 && matching(q.sid)?.length === 0) {
      const inUse = used.has(q.sid);
      findings.push({
        ...at,
        rule: 'queue_no_workers',
        severity: inUse ? 'warning' : 'info',
        certainty: 'certain',
        message: inUse
          ? 'No worker matches this queue right now, so its tasks can only wait.'
          : 'No worker matches this queue right now. No workflow uses it.',
        hint: 'Compare its expression with your workers’ attributes.',
      });
    }
    checkWorkerSide(p.ast, 'worker', at);
  }

  function lintWorkflow(workflow: Workflow, text: string): void {
    const top = { workflow, location: 'Whole workflow', expression: null };
    let routing: RawConfig['task_routing'];
    try {
      routing = (JSON.parse(text) as RawConfig | null)?.task_routing;
    } catch {
      routing = undefined;
    }
    if (!wellFormed(routing)) {
      findings.push({
        ...top,
        rule: 'invalid_config',
        severity: 'error',
        certainty: 'certain',
        message:
          'The configuration is not valid JSON with a "task_routing" section holding a list of filters.',
        hint: null,
      });
      return;
    }

    /** Filters already seen that keep every task they match (nothing leads out of them). */
    const keepers: { name: string; ast: Ast }[] = [];
    const unseenTaskNames = new Set<string>();

    (routing.filters ?? []).forEach((f, i) => {
      const name = f.filter_friendly_name ? `"${f.filter_friendly_name}"` : `${i + 1}`;
      const expression = f.expression ?? '';
      const at = { workflow, location: `Filter ${name}`, expression: expression || null };
      const steps = resolve(f.targets ?? []);
      const p = tryParse(expression);
      let reachable = true;

      if ('error' in p) {
        findings.push(broken(at, p.error));
      } else {
        const any = conjunctions(p.ast, 'task');
        const possible = any?.filter((c) => !impossible(c));
        if (possible?.length === 0) {
          reachable = false;
          findings.push({
            ...at,
            rule: 'filter_never_matches',
            severity: 'error',
            certainty: 'certain',
            message: 'No task can ever match this filter: its conditions contradict each other.',
            hint: 'Check for an AND that should be an OR.',
          });
        } else if (possible) {
          const blockers = possible.map((c) => keepers.find((k) => implies(c, k.ast, 'task')));
          if (blockers.every((b) => b !== undefined)) {
            reachable = false;
            const names = [...new Set(blockers.map((b) => b?.name))].join(' and ');
            findings.push({
              ...at,
              rule: 'filter_never_reached',
              severity: 'error',
              certainty: 'certain',
              message: `Never used: filter ${names} above it already takes and keeps every task it would match.`,
              hint: 'Move this filter up, or make the one above it more specific.',
            });
          }
        }
        for (const path of paths(p.ast, 'task', 'task')) {
          const attribute = dotted(path);
          if (!taskNames.has(attribute)) unseenTaskNames.add(attribute);
        }
        const last = steps.at(-1);
        if (last && (steps.some(noExit) || !last.skip_if)) keepers.push({ name, ast: p.ast });
      }

      if (steps.length === 0) {
        findings.push({
          ...at,
          rule: 'filter_without_steps',
          severity: 'error',
          certainty: 'certain',
          message: 'This filter has no routing steps, so it cannot send a task anywhere.',
          hint: 'Add a step with a queue.',
        });
      }
      lintSteps(workflow, `Filter ${name}`, steps, reachable && !('error' in p) ? p.ast : null);
    });

    if (routing.default_filter) {
      lintSteps(workflow, 'Default filter', resolve([routing.default_filter]), null);
    } else {
      // The docs say to always include one, but not what happens without it.
      findings.push({
        ...top,
        rule: 'missing_default_filter',
        severity: 'warning',
        certainty: 'certain',
        message: 'There is no default filter to catch tasks that match no other filter.',
        hint: 'Twilio recommends always having one.',
      });
    }

    if (data.taskAttributes.length > 0) {
      const unseen = [...unseenTaskNames];
      const lookalikes = unseen.flatMap((n) => {
        const near = closest(n, taskNames);
        return near ? [{ n, near }] : [];
      });
      for (const { n, near } of lookalikes) {
        findings.push({
          ...top,
          rule: 'unknown_task_attribute',
          severity: 'warning',
          certainty: 'possible',
          message: `No current task has the attribute "${n}".`,
          hint: `Did you mean "${near}"?`,
        });
      }
      const rest = unseen.filter((n) => !lookalikes.some((l) => l.n === n));
      if (rest.length > 0) {
        findings.push({
          ...top,
          rule: 'unknown_task_attribute',
          severity: 'info',
          certainty: 'possible',
          message: `Not on any of the ${data.taskAttributes.length} current tasks checked: ${rest.map((n) => `"${n}"`).join(', ')}.`,
          hint: 'Fine if those tasks are rare. Otherwise check the names.',
        });
      }
    }
  }

  function lintSteps(workflow: Workflow, where: string, steps: Step[], filter: Ast | null): void {
    const stuckAt = steps.findIndex(noExit);
    steps.forEach((s, i) => {
      used.add(s.queueSid);
      const location = where === 'Default filter' ? where : `${where}, step ${i + 1}`;
      const at = { workflow, location, expression: s.expression ?? null };
      const queue = queues.get(s.queueSid);
      if (!queue && !(s.queueSid && data.unknown?.queues)) {
        findings.push({
          ...at,
          rule: 'unknown_queue',
          severity: 'error',
          certainty: 'certain',
          message: s.queueSid
            ? `Queue ${s.queueSid} does not exist in this workspace.`
            : 'This step has no queue.',
          hint: 'Pick an existing queue.',
        });
      }
      if (stuckAt >= 0 && i > stuckAt) {
        findings.push({
          ...at,
          rule: 'step_never_reached',
          severity: 'error',
          certainty: 'certain',
          message: `Never reached: step ${stuckAt + 1} has no timeout and no skip rule, so tasks stay there.`,
          hint: `Add a timeout to step ${stuckAt + 1}.`,
        });
      }
      if (s.skip_if) lintSkipIf(at, s.skip_if);
      if (!s.expression) return;

      const p = tryParse(s.expression);
      if ('error' in p) {
        findings.push(broken(at, p.error));
        return;
      }
      const bare = unique(paths(p.ast, 'bare', 'strict')).map(dotted);
      if (bare.length > 0) {
        findings.push({
          ...at,
          rule: 'unprefixed_attribute',
          severity: 'warning',
          certainty: 'possible',
          message: `Twilio requires "task." or "worker." in front of: ${bare.join(', ')}.`,
          hint: `For example worker.${bare[0]}.`,
        });
        return;
      }
      checkWorkerSide(p.ast, 'strict', at);
      if (contradicts(filter, p.ast, queue?.targetWorkers)) {
        findings.push({
          ...at,
          rule: 'step_never_matches',
          severity: 'error',
          // Task attributes can change after the filter matched, so a clash with it is a guess.
          certainty: contradicts(null, p.ast, queue?.targetWorkers) ? 'certain' : 'possible',
          message:
            'No worker can ever match: the step contradicts itself, its filter or its queue.',
          hint: queue?.targetWorkers ? `The queue requires: ${queue.targetWorkers}` : null,
        });
        return;
      }
      // Without task attributes in it, the step picks the same workers for every task.
      const inQueue = matching(s.queueSid);
      if (inQueue?.length && paths(p.ast, 'task', 'strict').length === 0) {
        if (!inQueue.some((worker) => evaluate(p.ast, { bareScope: 'strict', worker }).result)) {
          findings.push({
            ...at,
            rule: 'step_no_workers',
            severity: 'warning',
            certainty: 'certain',
            message: `None of the ${inQueue.length} workers in queue "${queue?.friendlyName}" match this step right now.`,
            hint: 'Compare its expression with your workers’ attributes.',
          });
        }
      }
    });
  }

  /** https://www.twilio.com/docs/taskrouter/worker-presence lists the only variables allowed. */
  function lintSkipIf(
    step: Pick<LintFinding, 'workflow' | 'location' | 'expression'>,
    text: string,
  ): void {
    const at = { ...step, expression: text };
    const p = tryParse(text);
    if ('error' in p) {
      findings.push(broken(at, p.error));
      return;
    }
    for (const path of unique(allPaths(p.ast))) {
      const [head, variable] = path;
      if (head === 'workers' && path.length === 2) {
        if (variable === 'available' || variable === 'unavailable') continue;
        if (/^WA[0-9a-fA-F]{32}$/.test(String(variable))) {
          if (data.unknown?.activities || data.activities.some((a) => a.sid === variable)) continue;
          findings.push({
            ...at,
            rule: 'unknown_activity',
            severity: 'error',
            certainty: 'certain',
            message: `The skip rule uses activity ${variable}, which does not exist in this workspace.`,
            hint: null,
          });
          continue;
        }
      }
      findings.push({
        ...at,
        rule: 'unknown_skip_variable',
        severity: 'warning',
        certainty: 'possible',
        message: `The skip rule uses "${dotted(path)}", which Twilio does not document.`,
        hint: 'Documented: workers.available, workers.unavailable and workers.<activity SID>.',
      });
    }
  }
}

/** Hand-written files can hold anything; everything after this check relies on the shape. */
export function wellFormed(r: unknown): r is NonNullable<RawConfig['task_routing']> {
  const isObject = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v);
  const listOf = (v: unknown, each: (x: unknown) => boolean): boolean =>
    v === undefined || (Array.isArray(v) && v.every(each));
  return (
    isObject(r) &&
    (r.default_filter === undefined || isObject(r.default_filter)) &&
    listOf(r.filters, (f) => isObject(f) && listOf(f.targets, isObject))
  );
}

const noExit = (s: Step): boolean => !s.timeout && !s.skip_if;

/** Later steps inherit the queue of the step before them. */
function resolve(targets: RawTarget[]): Step[] {
  let queueSid = '';
  return targets.map((t) => ({ ...t, queueSid: (queueSid = t.queue ?? queueSid) }));
}

function broken(
  at: Pick<LintFinding, 'workflow' | 'location' | 'expression'>,
  error: string,
): LintFinding {
  return {
    ...at,
    rule: 'broken_expression',
    severity: 'error',
    certainty: 'possible', // our parser's opinion; TaskRouter may accept syntax the docs leave out
    message: `This expression can't be read: ${error}`,
    // Typical after pasting from a document; seen in a real workflow.
    hint: /[\u2018\u2019\u201c\u201d]/.test(at.expression ?? '')
      ? 'It contains curly quotes. Retype them as straight quotes (\' or ").'
      : null,
  };
}

/** Can no task and worker satisfy the filter, the step and the queue together? */
function contradicts(filter: Ast | null, step: Ast, queueText: string | undefined): boolean {
  const queue = queueText ? tryParse(queueText) : null;
  let all = conjunctions(step, 'strict');
  for (const [ast, bare] of [
    [filter, 'task'],
    [queue && 'ast' in queue ? queue.ast : null, 'worker'],
  ] as const) {
    if (!all || !ast) continue;
    const more = conjunctions(ast, bare);
    all = more && both(all, more);
  }
  return all !== null && all.every(impossible);
}

// ---------------------------------------------------------------------------------------------
// Attribute names and values

function allPaths(ast: Ast): Path[] {
  switch (ast.type) {
    case 'identifier':
      return [ast.path];
    case 'logical':
    case 'compare':
      return [...allPaths(ast.left), ...allPaths(ast.right)];
    case 'truthy':
      return allPaths(ast.operand);
    case 'array':
      return ast.elements.flatMap(allPaths);
    case 'literal':
      return [];
  }
}

/** Splits `worker.skills` into its owner and path; `bare` when strict mode can't tell. */
function owner(path: Path, bare: BareScope): ['task' | 'worker' | 'workers' | 'bare', Path] {
  const [head, ...rest] = path;
  if (head === 'task' || head === 'worker' || head === 'workers') return [head, rest];
  return [bare === 'strict' ? 'bare' : bare, path];
}

function paths(ast: Ast, whose: 'task' | 'worker' | 'bare', bare: BareScope): Path[] {
  return allPaths(ast)
    .map((p) => owner(p, bare))
    .filter(([o, rest]) => o === whose && rest.length > 0)
    .map(([, rest]) => rest);
}

/** Attribute name without array indexes: `licenses[0]` and `licenses` are the same attribute. */
const dotted = (path: Path): string => {
  const end = path.findIndex((s) => typeof s === 'number');
  return (end < 0 ? path : path.slice(0, end)).join('.');
};

const unique = (all: Path[]): Path[] => [...new Map(all.map((p) => [dotted(p), p])).values()];

function attributeNames(objects: Record<string, Value>[]): Set<string> {
  const names = new Set<string>();
  const visit = (o: Record<string, Value>, prefix: string): void => {
    for (const [k, v] of Object.entries(o)) {
      names.add(prefix + k);
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) visit(v, `${prefix}${k}.`);
    }
  };
  objects.forEach((o) => visit(o, ''));
  return names;
}

function walk(root: Record<string, Value>, path: Path): Value {
  let cur: Value = root;
  for (const seg of path) {
    if (typeof seg === 'number') break;
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return null;
    cur = Object.prototype.hasOwnProperty.call(cur, seg) ? (cur[seg] as Value) : null;
  }
  return cur;
}

const textValues = (v: Value | JsonValue): string[] =>
  typeof v === 'string'
    ? [v]
    : Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string')
      : [];

/** Text a worker attribute must equal or contain exactly: `skills HAS "x"`, `team == "x"`. */
function comparedText(ast: Ast, bare: BareScope): { path: Path; value: string }[] {
  if (ast.type === 'logical')
    return [...comparedText(ast.left, bare), ...comparedText(ast.right, bare)];
  if (ast.type !== 'compare' || !['==', 'HAS', 'IN'].includes(ast.op)) return [];
  const one = (id: Ast, value: CompareNode['right']): { path: Path; value: string }[] => {
    if (id.type !== 'identifier') return [];
    const [who, path] = owner(id.path, bare);
    if (who !== 'worker' || path.length === 0) return [];
    const items = value.type === 'array' ? value.elements : [value];
    return items.flatMap((v) =>
      v.type === 'literal' && typeof v.value === 'string' ? [{ path, value: v.value }] : [],
    );
  };
  return [...one(ast.left, ast.right), ...one(ast.right, ast.left)];
}

const normal = (s: string): string => s.toLowerCase().replace(/[_\s-]/g, '');

/** The known word `word` is probably a misspelling of, or null. Short words need the same letters. */
export function closest(word: string, known: Iterable<string>): string | null {
  const w = normal(word);
  const allowed = w.length >= 8 ? 2 : w.length >= 5 ? 1 : 0;
  let best: { k: string; d: number } | null = null;
  for (const k of known) {
    const d = distance(w, normal(k));
    if (k !== word && d <= allowed && (!best || d < best.d)) best = { k, d };
  }
  return best?.k ?? null;
}

/** Edit distance where swapping two neighbouring letters counts as one change. */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_x, i) => [i]);
  for (let j = 0; j <= b.length; j++) (d[0] as number[])[j] = j;
  const at = (i: number, j: number): number => (d[i] as number[])[j] as number;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, at(i - 2, j - 2) + 1);
      (d[i] as number[])[j] = v;
    }
  }
  return at(a.length, b.length);
}
