import { evaluate, type Value } from '@routing-explainer/expr';
import type { Twilio } from 'twilio';
import type { Workspace } from './data';
import { fetchWorkspace, isNotFound, mapLimit } from './fetch';
import { collectPaths, jsonField, msOf, str } from './history';
import {
  analyse,
  pickPaths,
  ReportError,
  tryParse,
  workerContext,
  type Path,
  type RawConfig,
  type Step,
} from './report';
import type { RawEvent } from './timeline';
import { newFindings, type Trial } from './tryworkflow';
import type { JsonValue, PastGroup, PastRoute, TryPastResponse } from './types';
import { BadChanges } from './whatif';

/**
 * Tries an edited workflow on tasks that entered it in the past, from their `task.created` events.
 *
 * How busy or available workers were is not recorded for all of them, so nothing here depends on it:
 * a task's route is the list of steps it would go through, each with the workers whose attributes
 * match TODAY. OBSERVED live on 2026-12-23: the event carries the attributes the task was created
 * with, and a first step skipped by skip_if is still recorded as the task's first step.
 */

export interface PastTask {
  sid: string;
  createdMs: number;
  attributes: Record<string, JsonValue>;
}
export interface PastData extends Workspace {
  workflow: { sid: string; friendlyName: string; configuration: string };
  /** Newest first. */
  tasks: PastTask[];
  /** False if there were too many to read. */
  complete: boolean;
}

/** TaskRouter refuses a StartDate older than 30 days: https://www.twilio.com/docs/taskrouter/api/event */
export const PAST_DAYS = [1, 7, 29];
/** The period is read in equal parts at the same time, so a cut-off list still covers all of it. */
const PARTS = 8;
const PER_PART = 500;
/** A Function gets 10 seconds, and reading takes up to about 4. */
export const COMPUTE_BUDGET_MS = 4000;
const GROUPS = 50;

export function parseDays(text: string | undefined): number {
  const days = Number(text);
  if (!PAST_DAYS.includes(days)) throw new BadChanges('Choose one of the listed periods.');
  return days;
}

/** All events of these types in the last `days`, and whether every part was read to its end. */
export async function readEvents(
  client: Twilio,
  workspaceSid: string,
  filters: { eventType: string; workflowSid?: string }[],
  days: number,
  now: Date,
): Promise<{ events: RawEvent[]; complete: boolean }> {
  const { events } = client.taskrouter.v1.workspaces(workspaceSid);
  const part = (days * 86_400_000) / PARTS;
  const at = (n: number) => new Date(now.getTime() - n * part);
  const queries = filters.flatMap((f) =>
    Array.from({ length: PARTS }, (_x, i) => ({ ...f, startDate: at(i + 1), endDate: at(i) })),
  );
  const parts = await mapLimit(queries, 10, (q) =>
    events.list({ ...q, pageSize: PER_PART, limit: PER_PART }),
  );
  return {
    events: (parts as unknown as RawEvent[][]).flat(),
    complete: parts.every((p) => p.length < PER_PART),
  };
}

/** READ-ONLY, like every fetch here. */
export async function fetchPast(
  client: Twilio,
  workspaceSid: string,
  workflowSid: string,
  days: number,
  now: Date,
): Promise<PastData> {
  const ws = client.taskrouter.v1.workspaces(workspaceSid);
  const [workflow, workspace, { events, complete }] = await Promise.all([
    ws
      .workflows(workflowSid)
      .fetch()
      .catch((e: unknown) => {
        if (isNotFound(e)) throw new BadChanges('This workflow no longer exists.');
        throw e;
      }),
    fetchWorkspace(client, workspaceSid),
    readEvents(client, workspaceSid, [{ eventType: 'task.created', workflowSid }], days, now),
  ]);
  const tasks = new Map<string, PastTask>(); // an event on a boundary is in two parts
  for (const e of events) {
    const sid = str(e, 'task_sid');
    if (sid)
      tasks.set(sid, {
        sid,
        createdMs: msOf(e),
        attributes: jsonField(e, 'task_attributes') ?? {},
      });
  }
  return {
    ...workspace,
    workflow: {
      sid: workflow.sid,
      friendlyName: workflow.friendlyName,
      configuration: workflow.configuration,
    },
    tasks: [...tasks.values()].sort((a, b) => b.createdMs - a.createdMs),
    complete,
  };
}

interface Followed {
  route: PastRoute;
  /** Where the task goes first: queue and matching workers. */
  first: string;
  /** Everything after that, and when it moves on. */
  rest: string;
  steps: Step[];
  /** Workers who match each step, by SID. */
  matching: string[][];
}

/** Follows tasks through one version of the workflow. Remembers answers: many tasks look alike. */
export function follower(data: Omit<PastData, 'tasks' | 'complete'>, configuration: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(configuration);
  } catch {
    throw new ReportError('The workflow configuration is not valid JSON.');
  }
  const workers = data.workers.map((w) => ({ sid: w.sid, context: workerContext(w) }));
  const inQueue = new Map<string, typeof workers>();
  const matches = new Map<string, string[]>();

  const queueWorkers = (s: Step): typeof workers => {
    let found = inQueue.get(s.queueSid);
    if (!found) {
      const p = s.queueTargetWorkers ? tryParse(s.queueTargetWorkers) : null;
      found = !p
        ? workers
        : 'error' in p
          ? []
          : workers.filter(
              (w) => evaluate(p.ast, { bareScope: 'worker', worker: w.context }).result,
            );
      inQueue.set(s.queueSid, found);
    }
    return found;
  };
  const stepWorkers = (s: Step, attributes: PastTask['attributes']): string[] => {
    const rule = s.targetExpression;
    if (!rule) return queueWorkers(s).map((w) => w.sid);
    const read: Path[] = [];
    collectPaths(rule, 'strict', read, []);
    const key = JSON.stringify([s.queueSid, rule, pickPaths(attributes, read)]);
    let found = matches.get(key);
    if (!found) {
      const p = tryParse(rule);
      const task = attributes as Record<string, Value>;
      found =
        'error' in p
          ? []
          : queueWorkers(s)
              .filter(
                (w) => evaluate(p.ast, { bareScope: 'strict', task, worker: w.context }).result,
              )
              .map((w) => w.sid);
      matches.set(key, found);
    }
    return found;
  };

  return (attributes: PastTask['attributes']): Followed => {
    const { steps, filterTrace } = analyse({
      task: {
        sid: '',
        attributes,
        assignmentStatus: 'pending',
        channel: '',
        ageSeconds: 0,
        priority: 0,
        dateCreated: '',
        queueSid: null,
        queueName: null,
      },
      workflow: { ...data.workflow, configuration: parsed },
      queues: data.queues,
      activities: data.activities,
      workers: [], // matched above, with a memory
      workerChannels: {},
      pendingTasks: [],
    });
    const matching = steps.map((s) => stepWorkers(s, attributes));
    const [head] = steps;
    const winner = filterTrace.find((f) => f.winner);
    return {
      steps,
      matching,
      route: {
        filterName:
          !head || head.filterIndex === null
            ? null
            : (head.filterName ?? `${head.filterIndex + 1}`),
        isDefault: steps.length > 0 && winner?.kind === 'default',
        steps: steps.map((s, i) => ({
          queueName: s.queueName,
          rule: s.targetExpression,
          skipIf: s.skipIf,
          timeoutSeconds: s.timeout,
          matchingWorkers: matching[i]?.length ?? 0,
        })),
      },
      first: head ? JSON.stringify([head.queueSid, matching[0]]) : 'nowhere',
      rest: JSON.stringify(steps.map((s, i) => [s.queueSid, matching[i], s.skipIf, s.timeout])),
    };
  };
}

/** Task attributes that either version reads; tasks that agree on these are routed alike. */
export function attributesRead(configurations: string[]): Path[] {
  const read: Path[] = [];
  for (const text of configurations) {
    const routing = (JSON.parse(text) as RawConfig).task_routing;
    for (const f of routing?.filters ?? []) {
      collectPaths(f.expression ?? null, 'task', read, []);
      for (const t of f.targets ?? []) collectPaths(t.expression ?? null, 'strict', read, []);
    }
    collectPaths(routing?.default_filter?.expression ?? null, 'strict', read, []);
  }
  return read;
}

export function tryPast(
  data: PastData,
  trial: Trial,
  days: number,
  now: Date = new Date(),
  clock: () => number = Date.now,
): TryPastResponse {
  const started = clock();
  const saved = data.workflow.configuration;
  const before = follower(data, saved);
  const after = follower(data, trial.configuration);
  const read = attributesRead([saved, trial.configuration]);

  type Answer = {
    change: 'first' | 'later' | 'none';
    key: string;
    before: PastRoute;
    after: PastRoute;
  };
  const answers = new Map<string, Answer>();
  const groups = new Map<string, PastGroup>();
  let tried = 0;
  let unchanged = 0;
  for (const task of data.tasks) {
    const alike = JSON.stringify(pickPaths(task.attributes, read));
    let answer = answers.get(alike);
    if (!answer) {
      if (clock() - started > COMPUTE_BUDGET_MS) break;
      const a = before(task.attributes);
      const b = after(task.attributes);
      const change = a.first !== b.first ? 'first' : a.rest !== b.rest ? 'later' : 'none';
      answer = {
        change,
        key: JSON.stringify([change, a.route, b.route]),
        before: a.route,
        after: b.route,
      };
      answers.set(alike, answer);
    }
    tried++;
    if (answer.change === 'none') {
      unchanged++;
      continue;
    }
    const group = groups.get(answer.key);
    if (group) group.count++;
    else
      groups.set(answer.key, {
        change: answer.change,
        count: 1,
        exampleSid: task.sid,
        before: answer.before,
        after: answer.after,
      });
  }
  const all = [...groups.values()].sort(
    (a, b) => Number(a.change === 'later') - Number(b.change === 'later') || b.count - a.count,
  );
  const total = (change: PastGroup['change']) =>
    all.reduce((n, g) => n + (g.change === change ? g.count : 0), 0);
  const { sid, friendlyName } = data.workflow;
  const side = (configuration: string) => ({
    ...data,
    workflows: { [sid]: { friendlyName, configuration } },
  });
  return {
    generatedAt: now.toISOString(),
    workflowName: friendlyName,
    days,
    tried,
    complete: data.complete && tried === data.tasks.length,
    first: total('first'),
    later: total('later'),
    unchanged,
    groups: all.slice(0, GROUPS),
    hiddenGroups: Math.max(0, all.length - GROUPS),
    newFindings: newFindings(side(saved), side(trial.configuration), sid),
  };
}
