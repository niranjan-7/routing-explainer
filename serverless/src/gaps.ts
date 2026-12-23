import { evaluate, type Ast, type CompareOp } from '@routing-explainer/expr';
import type { Twilio } from 'twilio';
import type { Workspace } from './data';
import { fetchWorkspace } from './fetch';
import { jsonField, msOf, str } from './history';
import { pickPaths, ReportError, tryParse, workerContext, type Path, type Step } from './report';
import { attributesRead, COMPUTE_BUDGET_MS, follower, readEvents, type PastTask } from './trypast';
import type { GapGroup, GapsResponse, JsonValue, SkillDemand } from './types';
import { toWorkerFilter, walk } from './verify';

/**
 * What the tasks of the last days needed, against the workers there are today. Every task is
 * followed through its workflow as it is saved now, as "try a change" does for past tasks. A task
 * counts as covered if a worker matches ANY step it could go through; whether that worker is ever
 * available is not considered.
 */

export interface GapsData extends Workspace {
  workflows: { sid: string; friendlyName: string; configuration: string }[];
  /** Newest first. */
  tasks: (PastTask & { workflowSid: string })[];
  canceled: Set<string>;
  complete: boolean;
}

const FEW = 2;
const SHOWN = 50;
/** TaskRouter sets these itself: they name a worker, not something a worker can learn. */
const BUILT_IN = new Set(['sid', 'friendly_name', 'activity_sid', 'activity_name']);

/** READ-ONLY. */
export async function fetchGaps(
  client: Twilio,
  workspaceSid: string,
  days: number,
  now: Date,
): Promise<GapsData> {
  const [workspace, workflows, { events, complete }] = await Promise.all([
    fetchWorkspace(client, workspaceSid),
    client.taskrouter.v1.workspaces(workspaceSid).workflows.list(),
    // Only a task nobody has accepted can be canceled:
    // https://www.twilio.com/docs/taskrouter/lifecycle-task-state
    readEvents(
      client,
      workspaceSid,
      [{ eventType: 'task.created' }, { eventType: 'task.canceled' }],
      days,
      now,
    ),
  ]);
  const tasks = new Map<string, GapsData['tasks'][number]>();
  const canceled = new Set<string>();
  for (const e of events) {
    const sid = str(e, 'task_sid');
    if (!sid) continue;
    if (e.eventType === 'task.canceled') canceled.add(sid);
    else
      tasks.set(sid, {
        sid,
        createdMs: msOf(e),
        attributes: jsonField(e, 'task_attributes') ?? {},
        workflowSid: str(e, 'workflow_sid'),
      });
  }
  return {
    ...workspace,
    workflows: workflows.map((w) => ({
      sid: w.sid,
      friendlyName: w.friendlyName,
      configuration: w.configuration,
    })),
    tasks: [...tasks.values()].sort((a, b) => b.createdMs - a.createdMs),
    canceled,
    complete,
  };
}

type Need = Pick<SkillDemand, 'attribute' | 'op' | 'value'>;
/** `a op b` read from b's side. */
const MIRROR: Partial<Record<CompareOp, CompareOp>> = {
  '==': '==',
  IN: 'HAS',
  HAS: 'IN',
  '>=': '<=',
  '<=': '>=',
  '>': '<',
  '<': '>',
};
const NEEDS = new Set<CompareOp>(['==', 'HAS', 'CONTAINS', 'IN', '>=', '<=', '>', '<']);

/** What a worker cannot do without. An OR leaves a choice, so nothing in it is counted. */
export function needsOf(ast: Ast, bare: 'worker' | 'strict', task: PastTask['attributes']): Need[] {
  if (ast.type === 'logical')
    return ast.op === 'AND'
      ? [...needsOf(ast.left, bare, task), ...needsOf(ast.right, bare, task)]
      : [];
  const attribute = (side: Ast): string | null => {
    if (side.type !== 'identifier') return null;
    let path: Path = side.path;
    if (path[0] === 'worker') path = path.slice(1);
    else if (path[0] === 'task' || path[0] === 'workers' || bare === 'strict') return null;
    if (path.length === 0 || path.some((s) => typeof s === 'number')) return null;
    return BUILT_IN.has(String(path[0])) ? null : path.join('.');
  };
  const valueOf = (side: Ast): JsonValue | undefined => {
    if (side.type === 'literal') return side.value;
    if (side.type === 'array') {
      const items = side.elements.map(valueOf);
      return items.some((i) => i === undefined) ? undefined : (items as JsonValue[]);
    }
    return side.type === 'identifier' && side.path[0] === 'task'
      ? walk(task, side.path.slice(1))
      : undefined;
  };
  if (ast.type === 'truthy') {
    const name = attribute(ast.operand);
    return name ? [{ attribute: name, op: '==', value: true }] : [];
  }
  if (ast.type !== 'compare') return [];
  const left = attribute(ast.left);
  const name = left ?? attribute(ast.right);
  const op = left ? ast.op : MIRROR[ast.op];
  const value = valueOf(left ? ast.right : ast.left);
  if (!name || !op || !NEEDS.has(op) || value === undefined || value === null) return [];
  if ((op === 'IN') !== Array.isArray(value) || (op !== 'IN' && typeof value === 'object'))
    return [];
  return [{ attribute: name, op: op as Need['op'], value }];
}

/** A step's whole rule with the task's values filled in, as TaskRouter's Workers filter takes it. */
function ruleOf(s: Step, task: PastTask['attributes']): string | null {
  let own = s.targetExpression;
  const p = own ? tryParse(own) : null;
  if (p && !('error' in p)) {
    try {
      own = toWorkerFilter(p.ast, task);
    } catch {
      // A value the task does not have, or a list: show the rule as it is written.
    }
  }
  return own && s.queueTargetWorkers
    ? `(${s.queueTargetWorkers}) AND (${own})`
    : own || s.queueTargetWorkers || null;
}

export function gaps(
  data: GapsData,
  days: number,
  now: Date = new Date(),
  clock: () => number = Date.now,
): GapsResponse {
  const started = clock();
  const names = new Map(data.workers.map((w) => [w.sid, w.friendlyName]));
  const contexts = data.workers.map(workerContext);

  interface Answer {
    needs: string[];
    reach: number;
    key: string;
    group: Omit<GapGroup, 'tasks' | 'canceled' | 'exampleSid'>;
  }
  const answers = new Map<string, Answer>();
  const demand = new Map<string, SkillDemand>();
  const keys = new Map<string, string>();
  /**
   * Rules may write a number as text: `level >= "4"`. That can mean something else for workers whose
   * own value is text, so the two count as one skill only if the same workers have both.
   */
  const demandKey = (need: Need): string => {
    const written = JSON.stringify(need);
    let key = keys.get(written);
    if (!key) {
      const { attribute, op, value } = need;
      const holders = contexts.flatMap((w, i) => (has(w, need) ? [i] : []));
      const shown = Array.isArray(value) ? value.map(String) : String(value);
      key = JSON.stringify([attribute, op, shown, holders]);
      keys.set(written, key);
      if (!demand.has(key)) demand.set(key, { ...need, tasks: 0, workers: holders.length });
    }
    return key;
  };
  const groups = new Map<string, GapGroup>();
  /** Null if the workflow can't be read. */
  const flows = new Map(
    data.workflows.map((w) => {
      try {
        return [
          w.sid,
          {
            name: w.friendlyName,
            follow: follower({ ...data, workflow: w }, w.configuration),
            read: attributesRead([w.configuration]),
          },
        ];
      } catch {
        return [w.sid, null];
      }
    }),
  );

  const work = (flow: NonNullable<ReturnType<typeof flows.get>>, task: PastTask): Answer => {
    const { route, steps, matching } = flow.follow(task.attributes);
    const workers = [...new Set(matching.flat())];
    const needs = new Set<string>();
    for (const s of steps) {
      for (const [text, bare] of [
        [s.queueTargetWorkers, 'worker'],
        [s.targetExpression, 'strict'],
      ] as const) {
        const p = text ? tryParse(text) : null;
        if (!p || 'error' in p) continue;
        for (const n of needsOf(p.ast, bare, task.attributes)) needs.add(demandKey(n));
      }
    }
    const group = {
      workflowName: flow.name,
      filterName: route.filterName,
      steps: steps.map((s, i) => ({
        queueName: s.queueName,
        rule: ruleOf(s, task.attributes),
        matchingWorkers: matching[i]?.length ?? 0,
      })),
      workers: workers.map((sid) => names.get(sid) ?? sid).sort(),
    };
    return { needs: [...needs], reach: workers.length, key: JSON.stringify(group), group };
  };

  const reach = { nobody: 0, one: 0, two: 0 };
  let counted = 0;
  let leftOut = 0;
  let inTime = true;
  for (const task of data.tasks) {
    const flow = flows.get(task.workflowSid);
    if (!flow) {
      leftOut++;
      continue;
    }
    const alike = JSON.stringify([task.workflowSid, pickPaths(task.attributes, flow.read)]);
    let answer = answers.get(alike);
    if (!answer) {
      if (clock() - started > COMPUTE_BUDGET_MS) {
        inTime = false;
        break;
      }
      try {
        answer = work(flow, task);
      } catch (e) {
        if (!(e instanceof ReportError)) throw e;
        flows.set(task.workflowSid, null);
        leftOut++;
        continue;
      }
      answers.set(alike, answer);
    }
    counted++;
    for (const key of answer.needs) (demand.get(key) as { tasks: number }).tasks++;
    if (answer.reach > FEW) continue;
    reach[(['nobody', 'one', 'two'] as const)[answer.reach] as keyof typeof reach]++;
    const canceled = data.canceled.has(task.sid) ? 1 : 0;
    const group = groups.get(answer.key);
    if (group) {
      group.tasks++;
      group.canceled += canceled;
    } else groups.set(answer.key, { ...answer.group, tasks: 1, canceled, exampleSid: task.sid });
  }

  const few = [...groups.values()].sort(
    (a, b) => a.workers.length - b.workers.length || b.tasks - a.tasks,
  );
  const skills = [...demand.values()].sort(
    (a, b) => b.tasks / b.workers - a.tasks / a.workers || b.tasks - a.tasks,
  );
  return {
    generatedAt: now.toISOString(),
    days,
    tasks: counted,
    complete: data.complete && inTime,
    leftOut,
    reach,
    groups: few.slice(0, SHOWN),
    hiddenGroups: Math.max(0, few.length - SHOWN),
    skills: skills.slice(0, SHOWN),
    hiddenSkills: Math.max(0, skills.length - SHOWN),
  };
}

/** Asks the expression engine, so that types and case are treated as in the real rules. */
function has(worker: ReturnType<typeof workerContext>, need: Need): boolean {
  const at = { start: 0, end: 0, text: '' };
  const literal = (value: JsonValue): Ast =>
    Array.isArray(value)
      ? { ...at, type: 'array', elements: value.map(literal) }
      : { ...at, type: 'literal', value: value as string };
  const left: Ast = { ...at, type: 'identifier', path: ['worker', ...need.attribute.split('.')] };
  const ast: Ast = { ...at, type: 'compare', op: need.op, left, right: literal(need.value) };
  return evaluate(ast, { bareScope: 'strict', worker }).result;
}
