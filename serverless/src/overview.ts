import type { OverviewData, RoutingData } from './data';
import { buildReport, ReportError, RuleCache, selectChannelCandidates } from './report';
import type { OverviewResponse, OverviewTask, RoutingReport, StuckCause } from './types';

type Unchannelled = Omit<OverviewData, 'channels'>;
type Task = Unchannelled['tasks'][number];

/** The same input the single-task report gets. Throws ReportError if the workflow is unusable. */
export function dataFor(all: Unchannelled, task: Task): Omit<RoutingData, 'workerChannels'> {
  const wf = all.workflows[task.workflowSid];
  if (!wf) throw new ReportError('The workflow of this task no longer exists.');
  let configuration: unknown;
  try {
    configuration = JSON.parse(wf.configuration);
  } catch {
    throw new ReportError('The workflow configuration is not valid JSON.');
  }
  return {
    task,
    workflow: { sid: task.workflowSid, friendlyName: wf.friendlyName, configuration },
    queues: all.queues,
    activities: all.activities,
    workers: all.workers,
    pendingTasks: all.tasks.filter(
      (t) => t.queueSid === task.queueSid && t.assignmentStatus === 'pending',
    ),
  };
}

/** Workers whose capacity decides something for at least one task, those needed most first. */
export function overviewCandidates(all: Unchannelled): string[] {
  const uses = new Map<string, number>();
  const rules = new RuleCache(all.workers, true);
  for (const task of all.tasks) {
    try {
      for (const sid of selectChannelCandidates(dataFor(all, task), { rules }))
        uses.set(sid, (uses.get(sid) ?? 0) + 1);
    } catch (e) {
      if (!(e instanceof ReportError)) throw e;
    }
  }
  return [...uses].sort((a, b) => b[1] - a[1]).map(([sid]) => sid);
}

/** The reason closest to being solved wins: a busy worker matters more than an offline one. */
export function causeOf(r: RoutingReport, lookedUp: (sid: string) => boolean): StuckCause {
  if (r.task.assignmentStatus === 'reserved') return 'being_offered';
  const step = r.currentTargetIndex;
  if (step === null) return 'no_step';
  let best: StuckCause = 'no_match';
  const rank: StuckCause[] = [
    'no_match',
    'nobody_available',
    'channel_off',
    'at_capacity',
    'not_checked',
    'can_route',
  ];
  for (const w of r.workers) {
    const cell = w.cells[step];
    if (!cell) continue;
    const has = (code: string) => cell.reasons.some((x) => x.code === code);
    if (has('expression_failed')) continue;
    const cause: StuckCause = cell.eligible
      ? 'can_route'
      : has('activity_unavailable')
        ? 'nobody_available'
        : !lookedUp(w.sid)
          ? 'not_checked'
          : has('no_capacity')
            ? 'at_capacity'
            : 'channel_off';
    if (rank.indexOf(cause) > rank.indexOf(best)) best = cause;
  }
  return best;
}

export function overview(all: OverviewData, now: Date = new Date()): OverviewResponse {
  const rules = new RuleCache(all.workers, true);
  const tasks = all.tasks.map((task): OverviewTask => {
    const base = {
      sid: task.sid,
      status: task.assignmentStatus,
      channel: task.channel,
      ageSeconds: task.ageSeconds,
      priority: task.priority,
      queueName: task.queueName,
      workflowName: all.workflows[task.workflowSid]?.friendlyName ?? task.workflowSid,
    };
    try {
      const workerChannels: RoutingData['workerChannels'] = {};
      for (const [sid, channels] of Object.entries(all.channels))
        workerChannels[sid] = channels[task.channel] ?? null;
      const report = buildReport({ ...dataFor(all, task), workerChannels }, now, { rules });
      const cause = causeOf(report, (sid) => sid in all.channels);
      const step = report.currentTargetIndex;
      return {
        ...base,
        queueName: step === null ? base.queueName : (report.targetTrace[step]?.queueName ?? null),
        step: step === null ? null : step + 1,
        cause,
        summary:
          cause === 'not_checked'
            ? 'Too many workers to check here. Explain this task to see the answer.'
            : report.verdict.summary,
      };
    } catch (e) {
      if (!(e instanceof ReportError)) throw e;
      return { ...base, step: null, cause: 'no_step', summary: e.message };
    }
  });
  return { generatedAt: now.toISOString(), tasks, hasMore: all.hasMore };
}
