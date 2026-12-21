import type { ChildKind, TaskRouterApi } from './api';
import {
  buildComplexConfiguration,
  COMPLEX_FILLER,
  COMPLEX_QUEUES,
  COMPLEX_SCENARIOS,
  COMPLEX_WORKERS,
  RESERVATION_TIMEOUT_SECONDS,
  type ComplexQueueKey,
  type ComplexTask,
} from './complex-plan';
import {
  BACKLOG,
  buildWorkflowConfiguration,
  DEMO_PREFIX,
  FILLERS,
  QUEUES,
  SCENARIOS,
  TASK_CHANNELS,
  WORKERS,
  type ChannelKey,
  type DemoTask,
  type DemoWorker,
  type QueueKey,
} from './demo-plan';

/** Persisted by the CLI so teardown can only ever target the workspace this script created. */
export interface SeedState {
  workspaceSid: string;
  friendlyName: string;
  createdAt: string;
  /**
   * True when seeded INTO an existing workspace (a Flex account allows only one: error 20001,
   * "Cannot create more than one Workspace for a Flex Account"). Teardown then deletes only the
   * recorded children and never the workspace.
   */
  shared?: boolean;
  workflowSid: string;
  /** The second workflow, from complex-plan.ts. */
  complexWorkflowSid?: string;
  queues: Record<string, string>;
  workers: Record<string, string>;
  tasks: Record<string, string>;
}

/** Prefix of every queue, workflow and worker name, and of tasks' `demo_seed`, in shared mode. */
export const SHARED_PREFIX = 'rxdemo_';

export interface SeedOptions {
  /** Add to this existing workspace instead of creating one. The caller must have the owner's OK. */
  intoWorkspaceSid?: string;
  log?: (msg: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** How long to wait for a filler task's reservation to appear. */
  reservationTimeoutMs?: number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function demoWorkspaceName(now: Date): string {
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 12); // YYYYMMDDHHmm
  return `${DEMO_PREFIX}${stamp}`;
}

export async function seed(api: TaskRouterApi, opts: SeedOptions = {}): Promise<SeedState> {
  const log = opts.log ?? (() => undefined);
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? (() => new Date());
  const reservationTimeoutMs = opts.reservationTimeoutMs ?? 30_000;

  const friendlyName = demoWorkspaceName(now());
  const shared = opts.intoWorkspaceSid !== undefined;
  const prefix = shared ? SHARED_PREFIX : '';
  let ws: { sid: string };
  if (opts.intoWorkspaceSid !== undefined) {
    const found = await api.fetchWorkspace(opts.intoWorkspaceSid);
    if (!found) throw new Error(`Workspace ${opts.intoWorkspaceSid} was not found.`);
    ws = found;
    log(`adding ${prefix}* items to existing workspace ${ws.sid} (${found.friendlyName})`);
  } else {
    // The workspace is created here, so every call below uses a SID this script created.
    ws = await api.createWorkspace({ friendlyName, multiTaskEnabled: true });
    log(`workspace ${ws.sid} (${friendlyName})`);
  }

  const state: SeedState = {
    workspaceSid: ws.sid,
    friendlyName,
    createdAt: now().toISOString(),
    ...(shared ? { shared } : {}),
    workflowSid: '',
    queues: {},
    workers: {},
    tasks: {},
  };

  const named = <T extends { friendlyName: string }>(x: T): T => ({
    ...x,
    friendlyName: prefix + x.friendlyName,
  });

  try {
    // Activities: docs say new workspaces get Offline, Unavailable and Available.
    // https://www.twilio.com/docs/taskrouter/api/activity
    const activities = await api.listActivities(ws.sid);
    const activitySid = (name: string): string => {
      const a = activities.find((x) => x.friendlyName === name);
      if (!a) throw new Error(`Expected default activity "${name}" in the new workspace`);
      return a.sid;
    };

    // Task channels: default channels are not documented, so create whatever is missing.
    const existing = new Set((await api.listTaskChannels(ws.sid)).map((c) => c.uniqueName));
    for (const ch of TASK_CHANNELS) {
      if (!existing.has(ch)) {
        if (shared) throw new Error(`The existing workspace has no "${ch}" task channel.`);
        await api.createTaskChannel(ws.sid, { friendlyName: ch, uniqueName: ch });
      }
    }

    const queueSids = {} as Record<QueueKey, string>;
    for (const key of Object.keys(QUEUES) as QueueKey[]) {
      const q = QUEUES[key];
      queueSids[key] = (await api.createTaskQueue(ws.sid, named(q))).sid;
      state.queues[key] = queueSids[key];
    }

    const workflow = await api.createWorkflow(ws.sid, {
      friendlyName: `${prefix}Demo routing`,
      configuration: JSON.stringify(buildWorkflowConfiguration(queueSids)),
    });
    state.workflowSid = workflow.sid;

    const complexQueueSids = {} as Record<ComplexQueueKey, string>;
    for (const key of Object.keys(COMPLEX_QUEUES) as ComplexQueueKey[]) {
      complexQueueSids[key] = (await api.createTaskQueue(ws.sid, named(COMPLEX_QUEUES[key]))).sid;
      state.queues[key] = complexQueueSids[key];
    }
    const complexWorkflow = await api.createWorkflow(ws.sid, {
      friendlyName: `${prefix}Complex routing`,
      configuration: JSON.stringify(buildComplexConfiguration(complexQueueSids)),
      taskReservationTimeout: RESERVATION_TIMEOUT_SECONDS,
    });
    state.complexWorkflowSid = complexWorkflow.sid;

    // Workers, then explicit channel capacity: default capacity is not documented.
    const createWorker = async (
      w: Omit<DemoWorker, 'activity'> & { activity: string; licenses?: string[] },
    ) => {
      const worker = await api.createWorker(ws.sid, {
        friendlyName: prefix + w.name,
        activitySid: activitySid(w.activity),
        attributes: JSON.stringify({
          skills: w.skills,
          languages: w.languages,
          level: w.level,
          licenses: w.licenses, // omitted from the JSON when undefined
        }),
      });
      state.workers[w.name] = worker.sid;
      for (const ch of TASK_CHANNELS) {
        const cfg = w.channels[ch] ?? { capacity: 1, available: true };
        await api.setWorkerChannel(ws.sid, worker.sid, ch, cfg);
      }
    };
    for (const w of [...WORKERS, ...COMPLEX_WORKERS]) await createWorker(w);
    log(
      `created ${Object.keys(state.workers).length} workers, ${Object.keys(state.queues).length} queues, 2 workflows`,
    );

    const taskAttributes = (a: Record<string, unknown>) =>
      shared
        ? {
            ...a,
            demo_seed: `${prefix}${friendlyName}`,
            // Worker names are prefixed, so the sticky agent's name must be too.
            ...(a.preferred_agent
              ? { preferred_agent: `${prefix}${String(a.preferred_agent)}` }
              : {}),
          }
        : a;
    const createTask = async (
      t: DemoTask | ComplexTask,
      workflowSid = workflow.sid,
    ): Promise<string> => {
      const task = await api.createTask(ws.sid, {
        workflowSid,
        attributes: JSON.stringify(taskAttributes(t.attributes)),
        taskChannel: t.channel satisfies ChannelKey,
      });
      state.tasks[t.key] = task.sid;
      return task.sid;
    };

    // Fillers: one at a time, each accepted before the next, so each lands on a distinct worker.
    // The Reservations API page was not reachable when this was written, so this step is
    // UNVERIFIED against live behaviour until the first real run.
    const fill = async (filler: DemoTask | ComplexTask, workflowSid: string) => {
      const taskSid = await createTask(filler, workflowSid);
      const reservation = await waitForReservation(
        api,
        ws.sid,
        taskSid,
        reservationTimeoutMs,
        sleep,
      );
      await api.acceptReservation(ws.sid, taskSid, reservation);
      log(`filler ${filler.key} accepted`);
    };
    for (const filler of FILLERS) await fill(filler, workflow.sid);
    await fill(COMPLEX_FILLER, complexWorkflow.sid);

    // Backlog first, so the `backlog` scenario task is queued behind them.
    for (const t of BACKLOG) await createTask(t);
    for (const s of SCENARIOS) {
      await createTask(s);
      log(`scenario ${s.key}: ${state.tasks[s.key]}`);
    }
    for (const s of COMPLEX_SCENARIOS) {
      await createTask(s, complexWorkflow.sid);
      log(`scenario ${s.key}: ${state.tasks[s.key]}`);
    }
  } catch (err) {
    // Partial seed: hand back what exists so the caller can persist it and tear it down.
    (err as { seedState?: SeedState }).seedState = state;
    throw err;
  }
  return state;
}

async function waitForReservation(
  api: TaskRouterApi,
  ws: string,
  taskSid: string,
  timeoutMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<string> {
  const step = 1000;
  for (let waited = 0; waited <= timeoutMs; waited += step) {
    const pending = await api.listPendingReservations(ws, taskSid);
    const first = pending[0];
    if (first) return first.sid;
    await sleep(step);
  }
  throw new Error(`No reservation appeared for filler task ${taskSid} within ${timeoutMs}ms`);
}

export class TeardownRefused extends Error {}

/**
 * Deletes the workspace recorded in `state`, but only after confirming it is the one this script
 * created: same SID, same friendly name, and the demo name prefix.
 */
export async function teardown(
  api: TaskRouterApi,
  state: SeedState,
  log: (msg: string) => void = () => undefined,
): Promise<'deleted' | 'already-gone'> {
  if (!state.friendlyName.startsWith(DEMO_PREFIX)) {
    throw new TeardownRefused(`State names "${state.friendlyName}", which is not a demo workspace`);
  }
  const live = await api.fetchWorkspace(state.workspaceSid);
  if (live === null) return 'already-gone';
  if (state.shared) return teardownShared(api, state, log);
  if (live.friendlyName !== state.friendlyName || !live.friendlyName.startsWith(DEMO_PREFIX)) {
    throw new TeardownRefused(
      `Workspace ${state.workspaceSid} is named "${live.friendlyName}", expected "${state.friendlyName}". Refusing to delete.`,
    );
  }
  // Workspace-delete cascade is not documented, so remove children explicitly first.
  for (const kind of ['tasks', 'workflows', 'taskQueues', 'workers'] as const) {
    for (const child of await api.listChildren(state.workspaceSid, kind)) {
      await api.deleteChild(state.workspaceSid, kind, child.sid);
    }
    log(`deleted ${kind}`);
  }
  await api.deleteWorkspace(state.workspaceSid);
  return 'deleted';
}

/** Shared workspace: check every recorded item is ours BEFORE deleting any, then delete only those. */
async function teardownShared(
  api: TaskRouterApi,
  state: SeedState,
  log: (msg: string) => void,
): Promise<'deleted'> {
  const items: [ChildKind, string][] = [
    ...Object.values(state.tasks).map((s): [ChildKind, string] => ['tasks', s]),
    ...[state.workflowSid, state.complexWorkflowSid ?? '']
      .filter(Boolean)
      .map((s): [ChildKind, string] => ['workflows', s]),
    ...Object.values(state.queues).map((s): [ChildKind, string] => ['taskQueues', s]),
    ...Object.values(state.workers).map((s): [ChildKind, string] => ['workers', s]),
  ];
  const present: [ChildKind, string][] = [];
  for (const [kind, sid] of items) {
    const name = await api.childName(state.workspaceSid, kind, sid);
    if (name === null) continue; // already gone
    if (!name.startsWith(SHARED_PREFIX)) {
      throw new TeardownRefused(
        `${sid} is named "${name}", not ${SHARED_PREFIX}*. Nothing deleted.`,
      );
    }
    present.push([kind, sid]);
  }
  for (const [kind, sid] of present) await api.deleteChild(state.workspaceSid, kind, sid);
  log(`deleted ${present.length} recorded items; the workspace itself was left alone`);
  return 'deleted';
}
