import twilio from 'twilio';
import type { ChildKind, TaskRouterApi } from './api';

/** SDK client from an API key if given, otherwise the auth token the local Functions already need. */
export function createClient(env: NodeJS.ProcessEnv): twilio.Twilio {
  const accountSid = env.TWILIO_ACCOUNT_SID || env.ACCOUNT_SID;
  const { TWILIO_API_KEY: key, TWILIO_API_SECRET: secret, AUTH_TOKEN: token } = env;
  if (accountSid && key && secret) return twilio(key, secret, { accountSid });
  if (accountSid && token && token !== 'replace_me') return twilio(accountSid, token);
  throw new Error(
    'Missing credentials: set ACCOUNT_SID and AUTH_TOKEN (or an API key) in serverless/.env. Personal/dev account only.',
  );
}

/** Adapter from the narrow `TaskRouterApi` to the Twilio Node SDK (twilio@5, taskrouter v1). */
export function createTwilioApi(env: NodeJS.ProcessEnv): TaskRouterApi {
  const tr = createClient(env).taskrouter.v1;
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
          remove: async (s: string) => {
            // Live (2026-12-21): TaskRouter refuses to delete a worker in an available activity.
            const offline = (await w(ws).activities.list({ friendlyName: 'Offline' }))[0];
            if (offline) await w(ws).workers(s).update({ activitySid: offline.sid });
            return w(ws).workers(s).remove();
          },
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

    async childName(ws, kind, sid) {
      try {
        if (kind === 'tasks') {
          const t = await w(ws).tasks(sid).fetch();
          const a = JSON.parse(t.attributes || '{}') as { demo_seed?: string };
          return a.demo_seed ?? '';
        }
        return (await w(ws)[kind](sid).fetch()).friendlyName;
      } catch (e) {
        if ((e as { status?: number }).status === 404) return null;
        throw e;
      }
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
