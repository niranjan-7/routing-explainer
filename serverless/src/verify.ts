import {
  evaluate,
  parse,
  ParseError,
  render,
  RenderError,
  type Ast,
} from '@routing-explainer/expr';
import type { RoutingData } from './data';
import { mapLimit } from './fetch';
import { PROBES } from './probes';
import { analyse, workerContext } from './report';
import type { JsonValue, VerifyCheck, VerifyReport, WorkerRef } from './types';

/** TaskRouter's own answer: the SIDs of the workers its Workers filter returns. */
export interface WorkerLister {
  list(filter: {
    targetWorkersExpression?: string;
    taskQueueSid?: string;
    available?: string;
  }): Promise<string[]>;
}

/** Thrown by a WorkerLister when TaskRouter refuses the expression itself (HTTP 400). */
export class ExpressionRejected extends Error {}

const ref = (data: RoutingData, sid: string): WorkerRef => ({
  sid,
  friendlyName: data.workers.find((w) => w.sid === sid)?.friendlyName ?? sid,
});

function compare(
  data: RoutingData,
  ours: Set<string>,
  theirs: string[],
): { agree: boolean; onlyOurs: WorkerRef[]; onlyTwilio: WorkerRef[] } {
  const t = new Set(theirs);
  const onlyOurs = [...ours].filter((s) => !t.has(s)).map((s) => ref(data, s));
  const onlyTwilio = [...t].filter((s) => !ours.has(s)).map((s) => ref(data, s));
  return { agree: onlyOurs.length === 0 && onlyTwilio.length === 0, onlyOurs, onlyTwilio };
}

type Meta = Pick<VerifyCheck, 'kind' | 'label' | 'targetIndex'>;

const notVerifiable = (m: Meta, expression: string | null, detail: string): VerifyCheck => ({
  ...m,
  expression,
  outcome: 'not_verifiable',
  detail,
  onlyOurs: [],
  onlyTwilio: [],
});

async function ask(
  data: RoutingData,
  lister: WorkerLister,
  m: Meta,
  expression: string | null,
  filter: Parameters<WorkerLister['list']>[0],
  ours: Set<string>,
): Promise<VerifyCheck> {
  try {
    const theirs = await lister.list(filter);
    const c = compare(data, ours, theirs);
    return {
      ...m,
      expression,
      outcome: c.agree ? 'agree' : 'disagree',
      detail: null,
      onlyOurs: c.onlyOurs,
      onlyTwilio: c.onlyTwilio,
    };
  } catch (e) {
    if (e instanceof ExpressionRejected) {
      return {
        ...m,
        expression,
        outcome: 'twilio_rejected',
        detail: e.message,
        onlyOurs: [],
        onlyTwilio: [],
      };
    }
    throw e;
  }
}

export function walk(root: JsonValue, path: (string | number)[]): JsonValue | undefined {
  let cur: JsonValue | undefined = root;
  for (const seg of path) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof seg === 'number') cur = Array.isArray(cur) ? cur[seg] : undefined;
    else if (typeof cur === 'object' && !Array.isArray(cur)) cur = cur[seg];
    else return undefined;
  }
  return cur;
}

/**
 * Turns a target expression into one TaskRouter's Workers filter understands: that filter only
 * knows workers, so `worker.x` becomes `x` and `task.x` is replaced by the task's actual value.
 * Throws RenderError (with a plain reason) when that is not possible.
 */
export function toWorkerFilter(expr: Ast, task: Record<string, JsonValue>): string {
  return render(expr, {
    identifier: (id) => {
      const [head, ...rest] = id.path;
      if (head === 'worker' && rest.length > 0) {
        return rest.reduce<string>(
          (acc, s) => (typeof s === 'number' ? `${acc}[${s}]` : acc ? `${acc}.${s}` : s),
          '',
        );
      }
      if (head === 'task') {
        const v = walk(task, rest);
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          return render({ type: 'literal', value: v, start: 0, end: 0, text: '' });
        }
        throw new RenderError(
          v === undefined
            ? `the task has no attribute "${id.text}", so there is no value to send`
            : `the task attribute "${id.text}" is not a single value, so it cannot be sent as a literal`,
        );
      }
      throw new RenderError(`"${id.text}" cannot be evaluated by TaskRouter's Workers filter`);
    },
  });
}

export interface VerifyOptions {
  probes?: boolean;
  concurrency?: number;
  now?: () => Date;
}

/**
 * Cross-checks our evaluator against TaskRouter's own evaluation (SPEC 5.3), using the Workers
 * list filters `TargetWorkersExpression`, `TaskQueueSid` and `Available`:
 * https://www.twilio.com/docs/taskrouter/api/worker#read-multiple-worker-resources
 */
export async function verifyTask(
  data: RoutingData,
  lister: WorkerLister,
  opts: VerifyOptions = {},
): Promise<VerifyReport> {
  const a = analyse(data);
  const jobs: (() => Promise<VerifyCheck>)[] = [];

  const seenQueues = new Set<string>();
  a.steps.forEach((s, si) => {
    const queueOurs = new Set(
      data.workers.filter((_w, wi) => a.evals[wi]?.[si]?.queueMatch).map((w) => w.sid),
    );
    if (!seenQueues.has(s.queueSid)) {
      seenQueues.add(s.queueSid);
      const m1: Meta = {
        kind: 'queue_target_workers',
        label: `Queue ${s.queueName}: target_workers expression`,
        targetIndex: si,
      };
      const m2: Meta = {
        kind: 'queue_membership',
        label: `Queue ${s.queueName}: workers eligible for the queue`,
        targetIndex: si,
      };
      if (s.queueTargetWorkers) {
        jobs.push(() =>
          ask(
            data,
            lister,
            m1,
            s.queueTargetWorkers,
            { targetWorkersExpression: s.queueTargetWorkers },
            queueOurs,
          ),
        );
      } else {
        jobs.push(async () =>
          notVerifiable(m1, null, 'the queue has no target_workers expression'),
        );
      }
      jobs.push(() => ask(data, lister, m2, null, { taskQueueSid: s.queueSid }, queueOurs));
    }

    if (s.targetExpression) {
      const m: Meta = {
        kind: 'target_expression',
        label: `Step ${si + 1} (${s.queueName}): target expression`,
        targetIndex: si,
      };
      const targetOurs = new Set(
        data.workers.filter((_w, wi) => a.evals[wi]?.[si]?.targetMatch).map((w) => w.sid),
      );
      try {
        const sent = toWorkerFilter(parse(s.targetExpression), data.task.attributes);
        jobs.push(() => ask(data, lister, m, sent, { targetWorkersExpression: sent }, targetOurs));
      } catch (e) {
        const why = e instanceof RenderError || e instanceof ParseError ? e.message : String(e);
        jobs.push(async () => notVerifiable(m, s.targetExpression, why));
      }
    }
  });

  const avail = new Set(
    data.workers
      .filter((w) => data.activities.find((x) => x.sid === w.activitySid)?.available)
      .map((w) => w.sid),
  );
  jobs.push(() =>
    ask(
      data,
      lister,
      { kind: 'availability', label: 'Workers in an available activity', targetIndex: null },
      null,
      { available: 'true' },
      avail,
    ),
  );

  const probeJobs: (() => Promise<VerifyCheck>)[] = [];
  if (opts.probes) {
    for (const p of PROBES) {
      const m: Meta = { kind: 'probe', label: p.label, targetIndex: null };
      probeJobs.push(async () => {
        let ours: Set<string> | null = null;
        let parseError = '';
        try {
          const ast = parse(p.expression);
          ours = new Set(
            data.workers
              .filter(
                (w) => evaluate(ast, { bareScope: 'worker', worker: workerContext(w) }).result,
              )
              .map((w) => w.sid),
          );
        } catch (e) {
          parseError = e instanceof ParseError ? e.message : String(e);
        }
        if (ours !== null)
          return ask(
            data,
            lister,
            m,
            p.expression,
            { targetWorkersExpression: p.expression },
            ours,
          );
        try {
          const theirs = await lister.list({ targetWorkersExpression: p.expression });
          return {
            ...m,
            expression: p.expression,
            outcome: 'we_reject' as const,
            detail: `Our parser refuses it (${parseError}) but TaskRouter accepted it.`,
            onlyOurs: [],
            onlyTwilio: theirs.map((s) => ref(data, s)),
          };
        } catch (e) {
          if (e instanceof ExpressionRejected) {
            return {
              ...m,
              expression: p.expression,
              outcome: 'agree' as const,
              detail: 'Both reject it.',
              onlyOurs: [],
              onlyTwilio: [],
            };
          }
          throw e;
        }
      });
    }
  }

  const concurrency = opts.concurrency ?? 10;
  const checks = await mapLimit(jobs, concurrency, (j) => j());
  const probes = opts.probes ? await mapLimit(probeJobs, concurrency, (j) => j()) : null;

  const bad = checks.filter((c) => c.outcome !== 'agree' && c.outcome !== 'not_verifiable');
  const unverifiable = checks.filter((c) => c.outcome === 'not_verifiable').length;
  const agrees = bad.length === 0;
  const summary = agrees
    ? `Evaluator agrees with TaskRouter on ${checks.length - unverifiable} checks` +
      (unverifiable ? ` (${unverifiable} could not be verified).` : '.')
    : `Evaluator disagrees with TaskRouter on ${bad.length} of ${checks.length} checks: ${bad.map((c) => c.label).join('; ')}.`;

  return {
    generatedAt: (opts.now?.() ?? new Date()).toISOString(),
    taskSid: data.task.sid,
    workerCount: data.workers.length,
    agrees,
    summary,
    checks,
    probes,
  };
}
