import type { TaskRouterApi } from './api';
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
  workflowSid: string;
  /** The second workflow, from complex-plan.ts. */
  complexWorkflowSid?: string;
  queues: Record<string, string>;
  workers: Record<string, string>;
  tasks: Record<string, string>;
}

export interface SeedOptions {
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

  // The workspace is created here, so every call below uses a SID this script created.
  const friendlyName = demoWorkspaceName(now());
  const ws = await api.createWorkspace({ friendlyName, multiTaskEnabled: true });
  log(`workspace ${ws.sid} (${friendlyName})`);

  const state: SeedState = {
    workspaceSid: ws.sid,
    friendlyName,
    createdAt: now().toISOString(),
    workflowSid: '',
    queues: {},
    workers: {},
    tasks: {},
  };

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
        await api.createTaskChannel(ws.sid, { friendlyName: ch, uniqueName: ch });
      }
    }

    const queueSids = {} as Record<QueueKey, string>;
    for (const key of Object.keys(QUEUES) as QueueKey[]) {
      const q = QUEUES[key];
      queueSids[key] = (await api.createTaskQueue(ws.sid, q)).sid;
      state.queues[key] = queueSids[key];
    }

    const workflow = await api.createWorkflow(ws.sid, {
      friendlyName: 'Demo routing',
      configuration: JSON.stringify(buildWorkflowConfiguration(queueSids)),
    });
    state.workflowSid = workflow.sid;

    const complexQueueSids = {} as Record<ComplexQueueKey, string>;
    for (const key of Object.keys(COMPLEX_QUEUES) as ComplexQueueKey[]) {
      complexQueueSids[key] = (await api.createTaskQueue(ws.sid, COMPLEX_QUEUES[key])).sid;
      state.queues[key] = complexQueueSids[key];
    }
    const complexWorkflow = await api.createWorkflow(ws.sid, {
      friendlyName: 'Complex routing',
      configuration: JSON.stringify(buildComplexConfiguration(complexQueueSids)),
      taskReservationTimeout: RESERVATION_TIMEOUT_SECONDS,
    });
    state.complexWorkflowSid = complexWorkflow.sid;

    // Workers, then explicit channel capacity: default capacity is not documented.
    const createWorker = async (
      w: Omit<DemoWorker, 'activity'> & { activity: string; licenses?: string[] },
    ) => {
      const worker = await api.createWorker(ws.sid, {
        friendlyName: w.name,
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

    const createTask = async (
      t: DemoTask | ComplexTask,
      workflowSid = workflow.sid,
    ): Promise<string> => {
      const task = await api.createTask(ws.sid, {
        workflowSid,
        attributes: JSON.stringify(t.attributes),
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
