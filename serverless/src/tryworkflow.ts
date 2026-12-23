import type { OverviewData } from './data';
import { lint, wellFormed } from './lint';
import { causeOf, dataFor } from './overview';
import { buildReport, ReportError, RuleCache, selectChannelCandidates } from './report';
import type {
  LintFinding,
  RoutingReport,
  TryWorkflowResponse,
  TriedRoute,
  TriedTask,
} from './types';
import { BadChanges } from './whatif';

/**
 * Tries an edited workflow on the tasks that are waiting in it, without saving anything.
 *
 * Saving a workflow does not move the tasks already in it, unless the update asks for that with
 * ReEvaluateTasks (https://www.twilio.com/docs/taskrouter/api/workflow). Confirmed live on
 * 2026-12-23, also that re-evaluating while saving identical rules moves nothing. So both sides answer the
 * same question, "where would this task go if it entered now?", and every difference is the edit.
 */

type Unchannelled = Omit<OverviewData, 'channels'>;
export interface Trial {
  workflowSid: string;
  /** The edited configuration as JSON text. */
  configuration: string;
}

const MAX_LENGTH = 200_000;

export function parseWorkflowSid(text: string | undefined): string {
  if (!/^WW[0-9a-fA-F]{32}$/.test(text ?? '')) throw new BadChanges('Choose a workflow.');
  return text as string;
}

export function parseTrial(workflowSid?: string, configuration?: string): Trial {
  const sid = parseWorkflowSid(workflowSid);
  if (!configuration) throw new BadChanges('Change something in the workflow first.');
  if (configuration.length > MAX_LENGTH) throw new BadChanges('This workflow is too large to try.');
  let routing: unknown;
  try {
    routing = (JSON.parse(configuration) as { task_routing?: unknown } | null)?.task_routing;
  } catch {
    routing = undefined;
  }
  if (!wellFormed(routing))
    throw new BadChanges(
      'The edited workflow is not readable. Undo the last change and try again.',
    );
  return { workflowSid: sid, configuration };
}

/** The same tasks as if they entered the workflow this moment, under the old and the new rules. */
function bothSides(all: Unchannelled, trial: Trial): { before: Unchannelled; after: Unchannelled } {
  const wf = all.workflows[trial.workflowSid];
  if (!wf) throw new BadChanges('This workflow no longer exists.');
  const tasks = all.tasks
    .filter((t) => t.workflowSid === trial.workflowSid)
    .map((t) => ({
      ...t,
      assignmentStatus: 'pending',
      ageSeconds: 0,
      queueSid: null,
      queueName: null,
    }));
  const before = { ...all, tasks };
  const edited = { ...wf, configuration: trial.configuration };
  return {
    before,
    after: { ...before, workflows: { ...all.workflows, [trial.workflowSid]: edited } },
  };
}

/** Workers whose capacity matters under the old or the new rules, those needed most first. */
export function tryCandidates(all: Unchannelled, trial: Trial): string[] {
  const { before, after } = bothSides(all, trial);
  const uses = new Map<string, number>();
  const rules = new RuleCache(all.workers, true);
  for (const side of [before, after]) {
    for (const task of side.tasks) {
      try {
        for (const sid of selectChannelCandidates(dataFor(side, task), { rules }))
          uses.set(sid, (uses.get(sid) ?? 0) + 1);
      } catch (e) {
        if (!(e instanceof ReportError)) throw e;
      }
    }
  }
  return [...uses].sort((a, b) => b[1] - a[1]).map(([sid]) => sid);
}

const NOWHERE: Omit<TriedRoute, 'summary'> = {
  filterName: null,
  isDefault: false,
  step: null,
  queueName: null,
  cause: 'no_step',
  matchingWorkers: 0,
  eligibleWorkers: 0,
};

interface Outcome {
  route: TriedRoute;
  /** Compared to see what the edit changes; never sent. */
  now: string;
  path: string;
}

function outcome(
  all: OverviewData,
  task: Unchannelled['tasks'][number],
  now: Date,
  rules: RuleCache,
): Outcome {
  let r: RoutingReport;
  try {
    const workerChannels = Object.fromEntries(
      Object.entries(all.channels).map(([sid, c]) => [sid, c[task.channel] ?? null]),
    );
    r = buildReport({ ...dataFor(all, task), workerChannels }, now, { rules });
  } catch (e) {
    if (!(e instanceof ReportError)) throw e;
    return { route: { ...NOWHERE, summary: e.message }, now: e.message, path: '' };
  }
  const at = r.currentTargetIndex;
  const winner = r.filterTrace.find((f) => f.winner);
  // Whom a step reaches: who matches it, and who of those could take the task this moment.
  const reach = (step: number) => {
    const matching = r.workers.filter(
      (w) => !w.cells[step]?.reasons.some((x) => x.code === 'expression_failed'),
    );
    return {
      matching: matching.map((w) => w.sid),
      eligible: matching.filter((w) => w.cells[step]?.eligible).map((w) => w.sid),
    };
  };
  const steps = r.targetTrace.map((t, i) => ({
    queue: t.queueSid,
    timeout: t.timeoutSeconds,
    skip: t.skipIf,
    skipped: t.status === 'skipped',
    ...reach(i),
  }));
  const step = at === null ? undefined : r.targetTrace[at];
  if (at === null || !step) {
    const summary =
      r.targetTrace.length === 0
        ? 'No filter takes this task, and there is no default filter.'
        : r.verdict.summary;
    return { route: { ...NOWHERE, summary }, now: 'nowhere', path: JSON.stringify(steps) };
  }
  const here = steps[at] as (typeof steps)[number];
  const cause = causeOf(r, (sid) => sid in all.channels);
  // Steps are numbered inside their own filter, the way the editor shows them.
  const first = r.targetTrace.findIndex((t) => t.filterIndex === step.filterIndex);
  return {
    route: {
      filterName: step.filterName ?? (step.filterIndex === null ? null : `${step.filterIndex + 1}`),
      isDefault: step.filterIndex === null,
      step: at - first + 1,
      queueName: step.queueName,
      cause,
      matchingWorkers: here.matching.length,
      eligibleWorkers: here.eligible.length,
      summary: r.verdict.summary,
    },
    // The filter is compared by what it does, so renaming or moving one is not a difference.
    now: JSON.stringify([winner?.kind, here.queue, here.matching, here.eligible]),
    path: JSON.stringify(steps),
  };
}

export function tryWorkflow(
  all: OverviewData,
  trial: Trial,
  now: Date = new Date(),
): TryWorkflowResponse {
  const { before, after } = bothSides(all, trial);
  const rules = new RuleCache(all.workers, true);
  const tasks = before.tasks.map((task, i): TriedTask => {
    const a = outcome({ ...before, channels: all.channels }, task, now, rules);
    const b = outcome({ ...after, channels: all.channels }, after.tasks[i] ?? task, now, rules);
    return {
      sid: task.sid,
      channel: task.channel,
      ageSeconds: all.tasks.find((t) => t.sid === task.sid)?.ageSeconds ?? 0,
      change: a.now !== b.now ? 'now' : a.path !== b.path ? 'later' : 'none',
      before: a.route,
      after: b.route,
    };
  });
  return {
    generatedAt: now.toISOString(),
    workflowName: after.workflows[trial.workflowSid]?.friendlyName ?? trial.workflowSid,
    tasks,
    hasMore: all.hasMore,
    newFindings: newFindings(before, after, trial.workflowSid),
  };
}

type LintSide = Omit<Unchannelled, 'tasks' | 'hasMore'> & {
  tasks: { attributes: Unchannelled['tasks'][number]['attributes'] }[];
};

/** Mistakes the linter finds in the edited workflow that it does not find in the saved one. */
export function newFindings(before: LintSide, after: LintSide, sid: string): LintFinding[] {
  const check = (side: LintSide) => {
    const wf = side.workflows[sid];
    if (!wf) return [];
    return lint({
      queues: side.queues,
      activities: side.activities,
      workers: side.workers,
      workflows: [{ sid, friendlyName: wf.friendlyName, configuration: wf.configuration }],
      taskAttributes: side.tasks.map((t) => t.attributes),
    }).findings.filter((f) => f.workflow !== null);
  };
  // Without the location: adding a filter or step renumbers the ones after it.
  const key = (f: LintFinding) => JSON.stringify([f.rule, f.message, f.expression]);
  const known = check(before).map(key);
  return check(after).filter((f) => {
    const i = known.indexOf(key(f));
    if (i >= 0) known.splice(i, 1);
    return i < 0;
  });
}
