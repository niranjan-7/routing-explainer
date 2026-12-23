import { evaluate } from '@routing-explainer/expr';
import type { OverviewData } from './data';
import { wellFormed } from './lint';
import { dataFor } from './overview';
import {
  buildReport,
  ReportError,
  RuleCache,
  tryParse,
  workerContext,
  type RawTarget,
} from './report';
import type { MapFilter, MapStep, WorkflowMapResponse } from './types';
import { BadChanges } from './whatif';

/**
 * One workflow as a picture: its filters in the order TaskRouter tries them, the steps of each, and
 * the tasks waiting at every step now. How a filter ends was OBSERVED on live TaskRouter on
 * 2026-12-22: a timeout on its last step cancels the task, although
 * https://www.twilio.com/docs/taskrouter/workflow-configuration says it goes on to the next match.
 */
export function workflowMap(
  all: OverviewData,
  workflowSid: string,
  now: Date = new Date(),
): WorkflowMapResponse {
  const wf = all.workflows[workflowSid];
  if (!wf) throw new BadChanges('This workflow no longer exists.');
  let routing: unknown;
  try {
    routing = (JSON.parse(wf.configuration) as { task_routing?: unknown } | null)?.task_routing;
  } catch {
    routing = undefined;
  }
  if (!wellFormed(routing)) throw new ReportError('The workflow configuration can’t be read.');

  const available = new Map(all.activities.map((a) => [a.sid, a.available]));
  const workers = all.workers.map((w) => ({
    context: workerContext(w),
    available: available.get(w.activitySid) ?? false,
  }));
  const queues = new Map(
    all.queues.map((q) => {
      const p = q.targetWorkers ? tryParse(q.targetWorkers) : null;
      const members = !p
        ? workers
        : 'error' in p
          ? []
          : workers.filter(
              (w) => evaluate(p.ast, { bareScope: 'worker', worker: w.context }).result,
            );
      return [
        q.sid,
        {
          name: q.friendlyName,
          workers: members.length,
          availableWorkers: members.filter((w) => w.available).length,
        },
      ];
    }),
  );

  const stepsOf = (targets: RawTarget[]): MapStep[] => {
    let inherited = '';
    return targets.map((t) => {
      inherited = t.queue ?? inherited; // a step without a queue uses the one before it
      const q = queues.get(inherited);
      return {
        queueName: q?.name ?? null,
        workers: q?.workers ?? 0,
        availableWorkers: q?.availableWorkers ?? 0,
        rule: t.expression ?? null,
        skipIf: t.skip_if ?? null,
        timeoutSeconds: typeof t.timeout === 'number' ? t.timeout : null,
        waiting: 0,
        oldestSeconds: null,
      };
    });
  };
  const filters: MapFilter[] = (routing.filters ?? []).map((f, i) => ({
    name: f.filter_friendly_name ?? `Filter ${i + 1}`,
    isDefault: false,
    expression: f.expression ?? null,
    steps: stepsOf(f.targets ?? []),
  }));
  if (routing.default_filter)
    filters.push({
      name: 'Default filter',
      isDefault: true,
      expression: null,
      steps: stepsOf([routing.default_filter]),
    });

  const tasks = all.tasks.filter((t) => t.workflowSid === workflowSid);
  let elsewhere = 0;
  const rules = new RuleCache(all.workers, true);
  for (const task of tasks) {
    const workerChannels = Object.fromEntries(
      Object.entries(all.channels).map(([sid, c]) => [sid, c[task.channel] ?? null]),
    );
    const r = buildReport({ ...dataFor(all, task), workerChannels }, now, { rules });
    const at = r.currentTargetIndex;
    const target = at === null ? undefined : r.targetTrace[at];
    const filter = !target
      ? undefined
      : target.filterIndex === null
        ? filters.find((f) => f.isDefault)
        : filters[target.filterIndex];
    // Steps are numbered over every filter the task can reach; the map numbers them per filter.
    const first = r.targetTrace.findIndex((t) => t.filterIndex === target?.filterIndex);
    const step = filter?.steps[(at ?? 0) - first];
    if (!step) {
      elsewhere++;
      continue;
    }
    step.waiting++;
    step.oldestSeconds = Math.max(step.oldestSeconds ?? 0, task.ageSeconds);
  }
  return {
    generatedAt: now.toISOString(),
    workflowName: wf.friendlyName,
    filters,
    waiting: tasks.length,
    elsewhere,
    hasMore: all.hasMore,
  };
}
