import type { Twilio } from 'twilio';
import type { RoutingData } from './data';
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

const isNotFound = (e: unknown): boolean => (e as { status?: number }).status === 404;

function parseJsonObject(text: string | undefined | null): Record<string, JsonValue> {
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
  opts: { includeChannels?: boolean } = {},
): Promise<RoutingData> {
  const ws = client.taskrouter.v1.workspaces(workspaceSid);

  let task;
  try {
    task = await ws.tasks(taskSid).fetch();
  } catch (e) {
    if (isNotFound(e)) throw new ReportError(`Task ${taskSid} was not found in this workspace.`);
    throw e;
  }

  const [workflow, queues, activities, workerList, pending] = await Promise.all([
    ws.workflows(task.workflowSid).fetch(),
    ws.taskQueues.list(),
    ws.activities.list(),
    ws.workers.list({ pageSize: 100 }), // list() follows pagination to the end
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

  const partial: Omit<RoutingData, 'workerChannels'> = {
    task: {
      sid: task.sid,
      attributes: parseJsonObject(task.attributes),
      assignmentStatus: task.assignmentStatus,
      channel: task.taskChannelUniqueName,
      ageSeconds: task.age,
      priority: task.priority,
      dateCreated: task.dateCreated.toISOString(),
      queueSid: task.taskQueueSid ?? null,
      queueName: task.taskQueueFriendlyName ?? null,
    },
    workflow: { sid: workflow.sid, friendlyName: workflow.friendlyName, configuration },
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
    pendingTasks: pending.map((p) => ({
      sid: p.sid,
      priority: p.priority,
      dateCreated: p.dateCreated.toISOString(),
    })),
  };

  // Only workers that already pass the expressions and activity need a capacity lookup.
  const candidates = opts.includeChannels === false ? [] : selectChannelCandidates(partial);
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
