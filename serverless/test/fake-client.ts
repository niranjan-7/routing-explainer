import type { Twilio } from 'twilio';
import type { RoutingData } from '../src/data';

/** A fake of the slice of the twilio@5 SDK that fetchRoutingData uses. */
export function fakeClient(
  data: RoutingData,
  opts: { failTaskFetch?: unknown; delayMs?: number } = {},
) {
  const stats = { channelLookups: 0, inFlight: 0, maxInFlight: 0, workerFetches: 0 };
  const fullWorker = (sid: string) => {
    const w = data.workers.find((x) => x.sid === sid)!;
    return { ...w, attributes: JSON.stringify(w.attributes) };
  };
  const ws = {
    tasks: Object.assign(
      (_sid: string) => ({
        fetch: async () => {
          if (opts.failTaskFetch) throw opts.failTaskFetch;
          const t = data.task;
          return {
            sid: t.sid,
            attributes: JSON.stringify(t.attributes),
            assignmentStatus: t.assignmentStatus,
            taskChannelUniqueName: t.channel,
            age: t.ageSeconds,
            priority: t.priority,
            dateCreated: new Date(t.dateCreated),
            taskQueueSid: t.queueSid ?? undefined,
            taskQueueFriendlyName: t.queueName ?? undefined,
            workflowSid: data.workflow.sid,
          };
        },
      }),
      {
        list: async () =>
          data.pendingTasks.map((p) => ({ ...p, dateCreated: new Date(p.dateCreated) })),
      },
    ),
    workflows: (_sid: string) => ({
      fetch: async () => ({
        sid: data.workflow.sid,
        friendlyName: data.workflow.friendlyName,
        configuration: JSON.stringify(data.workflow.configuration),
      }),
    }),
    taskQueues: { list: async () => data.queues },
    activities: { list: async () => data.activities },
    workers: Object.assign(
      (sid: string) => ({
        fetch: async () => {
          stats.workerFetches++;
          return fullWorker(sid);
        },
        workerChannels: (_name: string) => ({
          fetch: async () => {
            stats.channelLookups++;
            stats.inFlight++;
            stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
            await new Promise((r) => setTimeout(r, opts.delayMs ?? 0));
            stats.inFlight--;
            const c = data.workerChannels[sid];
            if (!c) throw Object.assign(new Error('not found'), { status: 404 });
            return {
              assignedTasks: c.assigned,
              configuredCapacity: c.configured,
              available: c.available,
            };
          },
        }),
      }),
      {
        // `ann` comes back WITHOUT attributes, as the docs say list responses may.
        list: async () =>
          data.workers.map((w) => ({
            ...w,
            attributes: w.friendlyName === 'ann' ? undefined : JSON.stringify(w.attributes),
          })),
      },
    ),
  };
  const client = { taskrouter: { v1: { workspaces: (_sid: string) => ws } } } as unknown as Twilio;
  return { client, stats };
}
