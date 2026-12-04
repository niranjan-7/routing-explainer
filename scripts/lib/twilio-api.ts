import twilio from 'twilio';
import type { ChildKind, TaskRouterApi } from './api';

/** Adapter from the narrow `TaskRouterApi` to the Twilio Node SDK (twilio@5, taskrouter v1). */
export function createTwilioApi(env: NodeJS.ProcessEnv): TaskRouterApi {
  const accountSid = env.TWILIO_ACCOUNT_SID;
  const apiKey = env.TWILIO_API_KEY;
  const apiSecret = env.TWILIO_API_SECRET;
  if (!accountSid || !apiKey || !apiSecret) {
    throw new Error(
      'Missing TWILIO_ACCOUNT_SID / TWILIO_API_KEY / TWILIO_API_SECRET. Copy serverless/.env.example to serverless/.env and fill it in (personal/dev account only).',
    );
  }
  const tr = twilio(apiKey, apiSecret, { accountSid }).taskrouter.v1;
  const w = (sid: string) => tr.workspaces(sid);

  const children = (ws: string, kind: ChildKind) => {
    switch (kind) {
      case 'tasks':
        return { list: () => w(ws).tasks.list(), remove: (s: string) => w(ws).tasks(s).remove() };
      case 'workflows':
        return {
          list: () => w(ws).workflows.list(),
          remove: (s: string) => w(ws).workflows(s).remove(),
        };
      case 'taskQueues':
        return {
          list: () => w(ws).taskQueues.list(),
          remove: (s: string) => w(ws).taskQueues(s).remove(),
        };
      case 'workers':
        return {
          list: () => w(ws).workers.list(),
          remove: (s: string) => w(ws).workers(s).remove(),
        };
    }
  };

  return {
    async createWorkspace(p) {
      const r = await tr.workspaces.create(p);
      return { sid: r.sid, friendlyName: r.friendlyName };
    },
    async fetchWorkspace(sid) {
      try {
        const r = await w(sid).fetch();
        return { sid: r.sid, friendlyName: r.friendlyName };
      } catch (e) {
        if ((e as { status?: number }).status === 404) return null;
        throw e;
      }
    },
    async deleteWorkspace(sid) {
      await w(sid).remove();
    },

    async listActivities(ws) {
      const r = await w(ws).activities.list();
      return r.map((a) => ({ sid: a.sid, friendlyName: a.friendlyName, available: a.available }));
    },
    async listTaskChannels(ws) {
      const r = await w(ws).taskChannels.list();
      return r.map((c) => ({ sid: c.sid, uniqueName: c.uniqueName }));
    },
    async createTaskChannel(ws, p) {
      await w(ws).taskChannels.create(p);
    },

    async createTaskQueue(ws, p) {
      const r = await w(ws).taskQueues.create(p);
      return { sid: r.sid, friendlyName: r.friendlyName };
    },
    async createWorkflow(ws, p) {
      const r = await w(ws).workflows.create(p);
      return { sid: r.sid, friendlyName: r.friendlyName };
    },
    async createWorker(ws, p) {
      const r = await w(ws).workers.create(p);
      return { sid: r.sid, friendlyName: r.friendlyName };
    },
    async setWorkerChannel(ws, workerSid, channel, p) {
      // Fetching a worker channel by TaskChannel unique name is documented:
      // https://www.twilio.com/docs/taskrouter/api/worker-channel
      await w(ws).workers(workerSid).workerChannels(channel).update(p);
    },

    async createTask(ws, p) {
      const r = await w(ws).tasks.create(p);
      return { sid: r.sid };
    },
    async listPendingReservations(ws, taskSid) {
      const r = await w(ws).tasks(taskSid).reservations.list({ reservationStatus: 'pending' });
      return r.map((x) => ({ sid: x.sid }));
    },
    async acceptReservation(ws, taskSid, reservationSid) {
      await w(ws)
        .tasks(taskSid)
        .reservations(reservationSid)
        .update({ reservationStatus: 'accepted' });
    },

    async listChildren(ws, kind) {
      const r = await children(ws, kind).list();
      return r.map((x) => ({ sid: x.sid }));
    },
    async deleteChild(ws, kind, sid) {
      await children(ws, kind).remove(sid);
    },
  };
}
