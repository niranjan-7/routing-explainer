import type { ChildKind, TaskRouterApi } from '../lib/api';
import { BACKLOG, DEMO_PREFIX, FILLERS, SCENARIOS, TASK_CHANNELS, WORKERS } from '../lib/demo-plan';
import { COMPLEX_SCENARIOS, COMPLEX_WORKERS } from '../lib/complex-plan';
import { demoWorkspaceName, seed, teardown, TeardownRefused, type SeedState } from '../lib/seeder';

/** In-memory TaskRouter. Records every workspace SID it is called with. */
function fakeApi(opts: { workspaceName?: string; failOnTaskNumber?: number } = {}) {
  const wsArgs = new Set<string>();
  const calls: string[] = [];
  const accepted: string[] = [];
  const children: Record<ChildKind, string[]> = {
    tasks: [],
    workflows: [],
    taskQueues: [],
    workers: [],
  };
  let n = 0;
  const sid = (p: string) => `${p}${++n}`;
  const track = (ws: string) => wsArgs.add(ws);
  let taskCount = 0;
  const childNames: Record<string, string | null> = {};
  const channels = ['default'];
  const attributes: string[] = [];
  const workspaceName = { value: opts.workspaceName };

  const api: TaskRouterApi = {
    async createWorkspace(p) {
      calls.push('createWorkspace');
      expect(p.multiTaskEnabled).toBe(true);
      return { sid: 'WS1', friendlyName: p.friendlyName };
    },
    async fetchWorkspace(s) {
      track(s);
      return { sid: s, friendlyName: workspaceName.value ?? 'x' };
    },
    async deleteWorkspace(s) {
      track(s);
      calls.push('deleteWorkspace');
    },
    async listActivities(ws) {
      track(ws);
      return [
        { sid: 'WA_off', friendlyName: 'Offline', available: false },
        { sid: 'WA_un', friendlyName: 'Unavailable', available: false },
        { sid: 'WA_av', friendlyName: 'Available', available: true },
      ];
    },
    async listTaskChannels(ws) {
      track(ws);
      return channels.map((c) => ({ sid: `TC_${c}`, uniqueName: c }));
    },
    async createTaskChannel(ws, p) {
      track(ws);
      calls.push(`channel:${p.uniqueName}`);
    },
    async createTaskQueue(ws, p) {
      track(ws);
      calls.push(`queue:${p.friendlyName}`);
      children.taskQueues.push(sid('WQ'));
      return { sid: `WQ_${p.friendlyName}`, friendlyName: p.friendlyName };
    },
    async createWorkflow(ws, p) {
      track(ws);
      calls.push('workflow');
      expect(() => JSON.parse(p.configuration)).not.toThrow();
      children.workflows.push('WW1');
      return { sid: 'WW1', friendlyName: p.friendlyName };
    },
    async createWorker(ws, p) {
      track(ws);
      children.workers.push(sid('WK'));
      return { sid: `WK_${p.friendlyName}`, friendlyName: p.friendlyName };
    },
    async setWorkerChannel(ws, workerSid, channel, p) {
      track(ws);
      calls.push(`wc:${workerSid}:${channel}:${p.capacity}:${p.available}`);
    },
    async createTask(ws, p) {
      track(ws);
      taskCount++;
      if (opts.failOnTaskNumber === taskCount) throw new Error('boom');
      const t = `WT${taskCount}`;
      children.tasks.push(t);
      calls.push(`task:${p.taskChannel}`);
      attributes.push(p.attributes);
      return { sid: t };
    },
    async listPendingReservations(ws, taskSid) {
      track(ws);
      return [{ sid: `WR_${taskSid}` }];
    },
    async acceptReservation(ws, taskSid, r) {
      track(ws);
      accepted.push(`${taskSid}:${r}`);
    },
    async childName(ws, _kind, s) {
      track(ws);
      return childNames[s] === undefined ? 'rxdemo_x' : childNames[s];
    },
    async listChildren(ws, kind) {
      track(ws);
      return children[kind].map((s) => ({ sid: s }));
    },
    async deleteChild(ws, kind, s) {
      track(ws);
      calls.push(`delete:${kind}:${s}`);
    },
  };
  return { api, wsArgs, calls, accepted, workspaceName, childNames, channels, attributes };
}

const fixedNow = () => new Date('2026-12-04T10:30:00Z');
const noSleep = async () => undefined;

describe('demoWorkspaceName', () => {
  it('uses the demo prefix, a timestamp, and no hyphens', () => {
    expect(demoWorkspaceName(fixedNow())).toBe(`${DEMO_PREFIX}202612041030`);
  });
});

describe('seed', () => {
  it('creates everything inside the single workspace it created', async () => {
    const f = fakeApi();
    const state = await seed(f.api, { now: fixedNow, sleep: noSleep });
    expect(state.workspaceSid).toBe('WS1');
    expect(state.friendlyName.startsWith(DEMO_PREFIX)).toBe(true);
    expect([...f.wsArgs]).toEqual(['WS1']);
  });

  it('creates missing task channels only, workers with explicit channel capacity, and all tasks', async () => {
    const f = fakeApi();
    const state = await seed(f.api, { now: fixedNow, sleep: noSleep });
    const created = f.calls.filter((c) => c.startsWith('channel:'));
    expect(created).toEqual(TASK_CHANNELS.map((c) => `channel:${c}`));
    expect(f.calls.filter((c) => c.startsWith('wc:'))).toHaveLength(
      (WORKERS.length + COMPLEX_WORKERS.length) * TASK_CHANNELS.length,
    );
    expect(f.calls).toContain('wc:WK_ann:sms:1:false');
    expect(f.calls).toContain('wc:WK_ben:sms:0:true');
    expect(f.calls).toContain('wc:WK_dev:chat:1:true');
    expect(Object.keys(state.tasks)).toHaveLength(
      FILLERS.length + 1 + BACKLOG.length + SCENARIOS.length + COMPLEX_SCENARIOS.length,
    );
    expect(Object.keys(state.workers)).toHaveLength(WORKERS.length + COMPLEX_WORKERS.length);
    expect(state.workflowSid).toBe('WW1');
  });

  it('accepts every filler, and creates fillers before backlog before scenarios', async () => {
    const f = fakeApi();
    const state = await seed(f.api, { now: fixedNow, sleep: noSleep });
    expect(f.accepted).toHaveLength(FILLERS.length + 1); // + the complex workflow's filler
    const order = Object.keys(state.tasks);
    expect(order.slice(0, FILLERS.length)).toEqual(FILLERS.map((x) => x.key));
    expect(order[FILLERS.length]).toBe('filler_claims');
    expect(order.slice(FILLERS.length + 1, FILLERS.length + 1 + BACKLOG.length)).toEqual(
      BACKLOG.map((x) => x.key),
    );
    expect(order.slice(-COMPLEX_SCENARIOS.length)).toEqual(COMPLEX_SCENARIOS.map((x) => x.key));
    expect(order[order.length - COMPLEX_SCENARIOS.length - 1]).toBe('backlog');
    expect(f.calls.filter((c) => c === 'task:sms')).toHaveLength(1);
  });

  it('times out clearly if a filler reservation never appears', async () => {
    const f = fakeApi();
    f.api.listPendingReservations = async () => [];
    await expect(
      seed(f.api, { now: fixedNow, sleep: noSleep, reservationTimeoutMs: 2000 }),
    ).rejects.toThrow(/No reservation appeared/);
  });

  it('attaches the partial state to the error so it can be torn down', async () => {
    const f = fakeApi({ failOnTaskNumber: 5 });
    let err: (Error & { seedState?: SeedState }) | undefined;
    try {
      await seed(f.api, { now: fixedNow, sleep: noSleep });
    } catch (e) {
      err = e as Error & { seedState?: SeedState };
    }
    expect(err?.message).toBe('boom');
    expect(err?.seedState?.workspaceSid).toBe('WS1');
    expect(Object.keys(err?.seedState?.tasks ?? {})).toHaveLength(4);
  });
});

const stateFor = (friendlyName: string): SeedState => ({
  workspaceSid: 'WSdemo',
  friendlyName,
  createdAt: '2026-12-04T10:30:00.000Z',
  workflowSid: 'WW1',
  queues: {},
  workers: {},
  tasks: {},
});

describe('teardown', () => {
  const name = `${DEMO_PREFIX}202612041030`;

  it('deletes children then the workspace when SID and name match', async () => {
    const f = fakeApi({ workspaceName: name });
    f.workspaceName.value = name;
    await seed(f.api, { now: fixedNow, sleep: noSleep });
    f.calls.length = 0;
    expect(await teardown(f.api, stateFor(name))).toBe('deleted');
    expect(f.calls.at(-1)).toBe('deleteWorkspace');
    expect(f.calls.filter((c) => c.startsWith('delete:'))).not.toHaveLength(0);
    expect([...f.wsArgs]).toEqual(['WS1', 'WSdemo']);
  });

  it('refuses, and deletes nothing, when the live workspace has a different name', async () => {
    const f = fakeApi({ workspaceName: 'Flex Task Assignment' });
    await expect(teardown(f.api, stateFor(name))).rejects.toBeInstanceOf(TeardownRefused);
    expect(f.calls).toEqual([]);
  });

  it('refuses a state whose name lacks the demo prefix without calling the API', async () => {
    const f = fakeApi({ workspaceName: 'Flex Task Assignment' });
    await expect(teardown(f.api, stateFor('Flex Task Assignment'))).rejects.toBeInstanceOf(
      TeardownRefused,
    );
    expect(f.wsArgs.size).toBe(0);
    expect(f.calls).toEqual([]);
  });

  it('refuses when the name matches the prefix but differs from the recorded name', async () => {
    const f = fakeApi({ workspaceName: `${DEMO_PREFIX}other` });
    await expect(teardown(f.api, stateFor(name))).rejects.toBeInstanceOf(TeardownRefused);
    expect(f.calls).toEqual([]);
  });

  it('reports already-gone when the workspace no longer exists', async () => {
    const f = fakeApi();
    f.api.fetchWorkspace = async () => null;
    expect(await teardown(f.api, stateFor(name))).toBe('already-gone');
    expect(f.calls).toEqual([]);
  });
});

describe('shared mode (a Flex account has exactly one workspace)', () => {
  const setup = async () => {
    const f = fakeApi({ workspaceName: 'Flex Task Assignment' });
    f.channels.push(...TASK_CHANNELS);
    const state = await seed(f.api, { now: fixedNow, sleep: noSleep, intoWorkspaceSid: 'WSflex' });
    return { f, state };
  };

  it('creates no workspace or channel, and marks everything it adds', async () => {
    const { f, state } = await setup();
    expect(state).toMatchObject({ workspaceSid: 'WSflex', shared: true });
    expect(f.calls.some((c) => /^(createWorkspace|channel:)/.test(c))).toBe(false);
    const queues = f.calls.filter((c) => c.startsWith('queue:'));
    expect(queues.every((c) => c.startsWith('queue:rxdemo_'))).toBe(true);
    expect(Object.values(state.workers).every((s) => s.startsWith('WK_rxdemo_'))).toBe(true);
    expect(f.attributes.every((a) => a.includes('"demo_seed":"rxdemo_'))).toBe(true);
    expect(f.attributes.some((a) => a.includes('"preferred_agent":"rxdemo_gus"'))).toBe(true);
  });

  it('refuses to add a missing task channel to a workspace it does not own', async () => {
    const f = fakeApi();
    await expect(seed(f.api, { intoWorkspaceSid: 'WSflex', sleep: noSleep })).rejects.toThrow(
      /no "chat" task channel/,
    );
    expect(f.calls).toEqual([]);
  });

  it('teardown deletes only the recorded items, never the workspace', async () => {
    const { f, state } = await setup();
    f.calls.length = 0;
    f.childNames[state.tasks.escalation!] = null; // already gone
    expect(await teardown(f.api, state)).toBe('deleted');
    const recorded = [state.tasks, state.queues, state.workers].flatMap((x) => Object.values(x));
    expect(f.calls).not.toContain('deleteWorkspace');
    expect(f.calls).toHaveLength(recorded.length - 1 + 2); // minus the gone task, plus 2 workflows
  });

  it('teardown deletes nothing if any recorded item is not a demo item', async () => {
    const { f, state } = await setup();
    f.calls.length = 0;
    f.childNames[state.workers.jon!] = 'Real Agent';
    await expect(teardown(f.api, state)).rejects.toBeInstanceOf(TeardownRefused);
    expect(f.calls).toEqual([]);
  });
});
