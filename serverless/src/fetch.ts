import type { Twilio } from 'twilio';
import type { LintData, OverviewData, RoutingData, Workspace } from './data';
import { overviewCandidates } from './overview';
import { ReportError, selectChannelCandidates } from './report';
import type { JsonValue } from './types';

/** Runs `fn` over `items` with at most `limit` calls in flight (SPEC 5.2: about 10). */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export const isNotFound = (e: unknown): boolean => (e as { status?: number }).status === 404;

export function parseJsonObject(text: string | undefined | null): Record<string, JsonValue> {
  if (!text) return {};
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, JsonValue>)
      : {};
  } catch {
    return {};
  }
}

/** The parts of a workspace that don't depend on a task. READ-ONLY. */
export async function fetchWorkspace(
  client: Twilio,
  workspaceSid: string,
  concurrency = 10,
): Promise<Workspace> {
  const ws = client.taskrouter.v1.workspaces(workspaceSid);
  const [queues, activities, workerList] = await Promise.all([
    ws.taskQueues.list(),
    ws.activities.list(),
    ws.workers.list({ pageSize: 100 }), // list() follows pagination to the end
  ]);
  // The docs say attributes may be missing from list responses; fetch those workers singly.
  const workers = await mapLimit(workerList, concurrency, async (w) => {
    const full =
      w.attributes === undefined || w.attributes === null ? await ws.workers(w.sid).fetch() : w;
    return {
      sid: w.sid,
      friendlyName: w.friendlyName,
      activitySid: w.activitySid,
      activityName: w.activityName,
      attributes: parseJsonObject(full.attributes),
    };
  });
  return {
    queues: queues.map((q) => ({
      sid: q.sid,
      friendlyName: q.friendlyName,
      targetWorkers: q.targetWorkers,
      maxReservedWorkers: q.maxReservedWorkers,
      taskOrder: q.taskOrder === 'LIFO' ? 'LIFO' : 'FIFO',
    })),
    activities: activities.map((a) => ({
      sid: a.sid,
      friendlyName: a.friendlyName,
      available: a.available,
    })),
    workers,
  };
}

/** How many current tasks the linter reads to learn which task attributes exist. */
export const LINT_TASK_SAMPLE = 200;

/** Everything the workflow linter needs: all workflows, the workspace, and a sample of tasks. */
export async function fetchLintData(client: Twilio, workspaceSid: string): Promise<LintData> {
  const ws = client.taskrouter.v1.workspaces(workspaceSid);
  const [workspace, workflows, tasks] = await Promise.all([
    fetchWorkspace(client, workspaceSid),
    ws.workflows.list(),
    ws.tasks.list({ limit: LINT_TASK_SAMPLE, pageSize: 100 }),
  ]);
  return {
    ...workspace,
    workflows: workflows.map((w) => ({
      sid: w.sid,
      friendlyName: w.friendlyName,
      configuration: w.configuration,
    })),
    taskAttributes: tasks.map((t) => parseJsonObject(t.attributes)),
  };
}

type TaskInstance = Awaited<
  ReturnType<ReturnType<ReturnType<Twilio['taskrouter']['v1']['workspaces']>['tasks']>['fetch']>
>;

const toTask = (task: TaskInstance): RoutingData['task'] => ({
  sid: task.sid,
  attributes: parseJsonObject(task.attributes),
  assignmentStatus: task.assignmentStatus,
  channel: task.taskChannelUniqueName,
  ageSeconds: task.age,
  priority: task.priority,
  dateCreated: task.dateCreated.toISOString(),
  queueSid: task.taskQueueSid ?? null,
  queueName: task.taskQueueFriendlyName ?? null,
});

/** The overview covers at most this many waiting tasks... */
export const OVERVIEW_TASKS = 200;
/** ...and looks up the capacity of at most this many workers, one request each. */
export const OVERVIEW_LOOKUPS = 300;

/** Reads the workspace once and explains many tasks from it. READ-ONLY. */
export async function fetchOverviewData(
  client: Twilio,
  workspaceSid: string,
  concurrency = 10,
  opts: {
    /** Only the tasks of this workflow. */
    workflowSid?: string;
    /** Which workers' capacity to look up, those needed most first. */
    candidates?: (data: Omit<OverviewData, 'channels'>) => string[];
  } = {},
): Promise<OverviewData> {
  const ws = client.taskrouter.v1.workspaces(workspaceSid);
  const [workspace, workflows, list] = await Promise.all([
    fetchWorkspace(client, workspaceSid, concurrency),
    ws.workflows.list(),
    ws.tasks.list({
      assignmentStatus: ['pending', 'reserved'],
      ...(opts.workflowSid ? { workflowSid: opts.workflowSid } : {}),
      ordering: 'DateCreated:asc',
      limit: OVERVIEW_TASKS + 1,
      pageSize: 100,
    }),
  ]);
  const partial: Omit<OverviewData, 'channels'> = {
    ...workspace,
    workflows: Object.fromEntries(workflows.map((w) => [w.sid, w])),
    tasks: list.slice(0, OVERVIEW_TASKS).map((t) => ({ ...toTask(t), workflowSid: t.workflowSid })),
    hasMore: list.length > OVERVIEW_TASKS,
  };
  const wanted = (opts.candidates ?? overviewCandidates)(partial).slice(0, OVERVIEW_LOOKUPS);
  const channels = await mapLimit(wanted, concurrency, async (sid) => {
    const all = await ws.workers(sid).workerChannels.list();
    return [
      sid,
      Object.fromEntries(
        all.map((c) => [
          c.taskChannelUniqueName,
          { assigned: c.assignedTasks, configured: c.configuredCapacity, available: c.available },
        ]),
      ),
    ] as const;
  });
  return { ...partial, channels: Object.fromEntries(channels) };
}

/**
 * Reads everything the report needs from TaskRouter. READ-ONLY: it only fetches and lists.
 * Field names follow the twilio@5 Node SDK (taskrouter v1) and the REST docs:
 * https://www.twilio.com/docs/taskrouter/api
 */
export async function fetchRoutingData(
  client: Twilio,
  workspaceSid: string,
  taskSid: string,
  concurrency = 10,
  opts: {
    includeChannels?: boolean;
    /** Which workers' capacity to look up. */
    candidates?: (data: Omit<RoutingData, 'workerChannels'>) => string[];
  } = {},
): Promise<RoutingData> {
  const ws = client.taskrouter.v1.workspaces(workspaceSid);

  let task;
  try {
    task = await ws.tasks(taskSid).fetch();
  } catch (e) {
    if (isNotFound(e))
      throw new ReportError(`Task ${taskSid} was not found in this workspace.`, 'task_not_found');
    throw e;
  }

  const [workflow, workspace, pending] = await Promise.all([
    ws.workflows(task.workflowSid).fetch(),
    fetchWorkspace(client, workspaceSid, concurrency),
    task.taskQueueSid
      ? ws.tasks.list({ taskQueueSid: task.taskQueueSid, assignmentStatus: ['pending'] })
      : Promise.resolve([]),
  ]);

  let configuration: unknown;
  try {
    configuration = JSON.parse(workflow.configuration);
  } catch {
    throw new ReportError('The workflow configuration is not valid JSON.');
  }

  const partial: Omit<RoutingData, 'workerChannels'> = {
    task: toTask(task),
    workflow: { sid: workflow.sid, friendlyName: workflow.friendlyName, configuration },
    ...workspace,
    pendingTasks: pending.map((p) => ({
      sid: p.sid,
      priority: p.priority,
      dateCreated: p.dateCreated.toISOString(),
    })),
  };

  // Only workers that already pass the expressions and activity need a capacity lookup.
  const candidates =
    opts.includeChannels === false ? [] : (opts.candidates ?? selectChannelCandidates)(partial);
  const channels = await mapLimit(candidates, concurrency, async (sid) => {
    try {
      const c = await ws.workers(sid).workerChannels(partial.task.channel).fetch();
      return [
        sid,
        { assigned: c.assignedTasks, configured: c.configuredCapacity, available: c.available },
      ] as const;
    } catch (e) {
      if (isNotFound(e)) return [sid, null] as const;
      throw e;
    }
  });

  return { ...partial, workerChannels: Object.fromEntries(channels) };
}
