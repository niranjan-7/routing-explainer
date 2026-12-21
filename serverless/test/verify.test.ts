import { parse, RenderError } from '@routing-explainer/expr';
import type { Twilio } from 'twilio';
import { handleRoutingVerify } from '../src/handler';
import { PROBES } from '../src/probes';
import { twilioWorkerLister } from '../src/twilio-lister';
import { ExpressionRejected, toWorkerFilter, verifyTask, type WorkerLister } from '../src/verify';
import { fakeClient } from './fake-client';
import { dataFor, queueSid, workerSid } from './fixtures';

const sids = (...names: string[]) => names.map(workerSid);
const ALL = ['ann', 'ben', 'cara', 'dev', 'eli', 'fay'];
const REJECT = 'reject';

type Filter = Parameters<WorkerLister['list']>[0];

/**
 * A stand-in for TaskRouter whose answers are written BY HAND from the seed plan (worker
 * attributes and queue definitions), independently of our evaluator. It throws on any filter it
 * was not told about, so the tests also pin the exact expression text we send.
 */
function hand(
  answers: Record<string, string[] | typeof REJECT>,
  calls: Filter[] = [],
): WorkerLister {
  return {
    async list(filter) {
      calls.push(filter);
      const key = JSON.stringify(filter);
      const a = answers[key];
      if (a === undefined) throw new Error(`Unexpected TaskRouter filter: ${key}`);
      if (a === REJECT) throw new ExpressionRejected('Invalid expression');
      return sids(...a);
    },
  };
}
const byExpr = (e: string) => JSON.stringify({ targetWorkersExpression: e });
const byQueue = (k: string) => JSON.stringify({ taskQueueSid: queueSid(k as 'general') });

const SEEDED: Record<string, string[]> = {
  // queue target_workers, from scripts/lib/demo-plan.ts QUEUES and WORKERS
  [byExpr('skills HAS "billing"')]: [],
  [byExpr('languages HAS "fr"')]: ['fay'],
  [byExpr('skills HAS "support"')]: ['ann', 'ben', 'eli', 'fay'],
  [byExpr('skills HAS "vip"')]: ['dev'],
  [byQueue('billing')]: [],
  [byQueue('french')]: ['fay'],
  [byQueue('general')]: ['ann', 'ben', 'eli', 'fay'],
  [byQueue('vip')]: ['dev'],
  // target expressions with the task's values inlined
  [byExpr('"billing" IN skills')]: [],
  [byExpr('"fr" IN languages')]: ['fay'],
  [byExpr('level >= 4')]: ['dev', 'fay'],
  [JSON.stringify({ available: 'true' })]: ['ann', 'ben', 'dev'],
};

describe('verifyTask on the five seeded scenarios: zero disagreements', () => {
  it.each([
    ['noSkillMatch', 7],
    ['allOffline', 7],
    ['chatCapacityFull', 3],
    ['wrongChannel', 3],
    ['backlog', 5],
  ] as const)('%s', async (key, checks) => {
    const seeded = { ...SEEDED, [byExpr('skills HAS "vip"')]: ['dev'] };
    const r = await verifyTask(dataFor(key), hand(seeded));
    expect(r.checks).toHaveLength(checks);
    expect(r.checks.filter((c) => c.outcome !== 'agree')).toEqual([]);
    expect(r.agrees).toBe(true);
    expect(r.summary).toBe(`Evaluator agrees with TaskRouter on ${checks} checks.`);
    expect(r.probes).toBeNull();
    expect(r.workerCount).toBe(6);
  });

  it('sends the expected questions for noSkillMatch (billing)', async () => {
    const calls: Filter[] = [];
    await verifyTask(dataFor('noSkillMatch'), hand(SEEDED, calls));
    expect(calls).toEqual([
      { targetWorkersExpression: 'skills HAS "billing"' },
      { taskQueueSid: 'TQ_billing' },
      { targetWorkersExpression: '"billing" IN skills' },
      { targetWorkersExpression: 'skills HAS "support"' },
      { taskQueueSid: 'TQ_general' },
      { targetWorkersExpression: '"billing" IN skills' },
      { available: 'true' },
    ]);
  });

  it('inlines the task language for allOffline, and asks about the skipped French step too', async () => {
    const calls: Filter[] = [];
    await verifyTask(dataFor('allOffline'), hand(SEEDED, calls));
    expect(calls.filter((c) => c.targetWorkersExpression === '"fr" IN languages')).toHaveLength(2);
    expect(calls).toContainEqual({ taskQueueSid: 'TQ_french' });
  });

  it('sends nothing task-specific for the default filter (no target expression)', async () => {
    const calls: Filter[] = [];
    await verifyTask(dataFor('chatCapacityFull'), hand(SEEDED, calls));
    expect(calls).toEqual([
      { targetWorkersExpression: 'skills HAS "support"' },
      { taskQueueSid: 'TQ_general' },
      { available: 'true' },
    ]);
  });
});

describe('verifyTask: finding problems', () => {
  it('reports workers only we or only TaskRouter selected', async () => {
    const answers = { ...SEEDED, [byExpr('"billing" IN skills')]: ['ann'] };
    const r = await verifyTask(dataFor('noSkillMatch'), hand(answers));
    expect(r.agrees).toBe(false);
    const bad = r.checks.filter((c) => c.outcome === 'disagree');
    expect(bad).toHaveLength(2); // both steps send the same expression
    expect(bad[0]).toMatchObject({
      kind: 'target_expression',
      expression: '"billing" IN skills',
      onlyOurs: [],
      onlyTwilio: [{ sid: workerSid('ann'), friendlyName: 'ann' }],
    });
    expect(r.summary).toMatch(/^Evaluator disagrees with TaskRouter on 2 of 7 checks: Step 1/);
  });

  it('reports a worker only our evaluator selected', async () => {
    const answers = { ...SEEDED, [byQueue('vip')]: [] };
    const r = await verifyTask(dataFor('backlog'), hand(answers));
    const bad = r.checks.find((c) => c.outcome === 'disagree')!;
    expect(bad.kind).toBe('queue_membership');
    expect(bad.onlyOurs).toEqual([{ sid: workerSid('dev'), friendlyName: 'dev' }]);
  });

  it('flags an expression TaskRouter refuses', async () => {
    const answers = { ...SEEDED, [byExpr('level >= 4')]: REJECT } as Record<
      string,
      string[] | 'reject'
    >;
    const r = await verifyTask(dataFor('backlog'), hand(answers));
    const bad = r.checks.find((c) => c.outcome === 'twilio_rejected')!;
    expect(bad).toMatchObject({ expression: 'level >= 4', detail: 'Invalid expression' });
    expect(r.agrees).toBe(false);
  });

  it('does not count what it cannot verify as agreement or disagreement', async () => {
    const data = dataFor('backlog');
    const cfg = data.workflow.configuration as {
      task_routing: { filters: { targets: { expression: string }[] }[] };
    };
    cfg.task_routing.filters[2]!.targets[0]!.expression = 'worker.level >= task.minlevel';
    const r = await verifyTask(data, hand(SEEDED));
    const nv = r.checks.filter((c) => c.outcome === 'not_verifiable');
    expect(nv).toHaveLength(1);
    expect(nv[0]!.detail).toMatch(/no attribute "task.minlevel"/);
    expect(r.agrees).toBe(true);
    expect(r.summary).toBe(
      'Evaluator agrees with TaskRouter on 4 checks (1 could not be verified).',
    );
  });

  it('propagates real API failures instead of hiding them', async () => {
    const lister: WorkerLister = { list: async () => Promise.reject(new Error('503 upstream')) };
    await expect(verifyTask(dataFor('chatCapacityFull'), lister)).rejects.toThrow('503 upstream');
  });

  it('notes a queue with no target_workers as not verifiable', async () => {
    const data = dataFor('chatCapacityFull');
    data.queues.find((q) => q.sid === 'TQ_general')!.targetWorkers = '';
    const r = await verifyTask(
      data,
      hand({
        [byQueue('general')]: ALL,
        [JSON.stringify({ available: 'true' })]: ['ann', 'ben', 'dev'],
      }),
    );
    expect(r.checks[0]).toMatchObject({ kind: 'queue_target_workers', outcome: 'not_verifiable' });
  });
});

describe('toWorkerFilter', () => {
  const task = {
    required: 'es',
    n: 4,
    vip: true,
    tags: ['a'],
    customer: { tier: 'Gold' },
    quoted: `it's "x"`,
  };
  it.each([
    ['task.required IN worker.languages', '"es" IN languages'],
    ['worker.level >= task.n', 'level >= 4'],
    ['task.vip == true AND worker.skills HAS "x"', 'true == true AND skills HAS "x"'],
    ['task.customer.tier == worker.routing.tier', '"Gold" == routing.tier'],
    [
      'worker.friendly_name == "ann" OR (worker.sid == "x" AND worker.level > 1)',
      'friendly_name == "ann" OR (sid == "x" AND level > 1)',
    ],
    ['worker.skills[0] == "a"', 'skills[0] == "a"'],
  ])('%s -> %s', (src, out) => {
    expect(toWorkerFilter(parse(src), task)).toBe(out);
  });

  it.each([
    ['worker.x == task.missing', /no attribute "task.missing"/],
    ['worker.x HAS task.tags', /not a single value/],
    ['worker.x == task.customer', /not a single value/],
    ['worker.x == task.quoted', /both quote characters/],
    ['skills HAS "x"', /cannot be evaluated by TaskRouter/],
    ['workers.available == 0', /cannot be evaluated by TaskRouter/],
    ['worker == 1', /cannot be evaluated by TaskRouter/],
  ])('refuses %s', (src, why) => {
    expect(() => toWorkerFilter(parse(src), task)).toThrow(RenderError);
    expect(() => toWorkerFilter(parse(src), task)).toThrow(why);
  });
});

describe('probes (behaviour the docs leave open)', () => {
  // What live TaskRouter answered on 2026-12-21 (translated to the fixture's workers).
  const ours: Record<string, string[] | typeof REJECT> = {
    'friendly_name != ""': ALL,
    'friendly_name has "x" or sid != ""': ALL,
    'friendly_name = friendly_name': ALL,
    'zz_missing == "x"': [],
    'zz_missing != "x"': ALL,
    'zz_missing NOT IN ["x"]': [],
    'zz_missing < 5': [],
    'friendly_name == 3': [],
    'friendly_name != 3': [],
    'friendly_name == "NO_SUCH_NAME_UPPER"': [],
    'friendly_name < "c"': ['ann', 'ben'],
    '"4" == 4': ALL,
    'sid HAS sid': ALL,
    'friendly_name CONTAINS "A"': ['ann', 'cara', 'fay'],
    'friendly_name NOT IN ["ann", "ben"]': ['cara', 'dev', 'eli', 'fay'],
    'sid != "" OR sid == "" AND sid == "x"': ALL,
    'NOT friendly_name == "x"': REJECT,
    'friendly_name >- "a"': [],
    'friendly_name <- ["ann", "ben"]': [],
  };
  const asKeys = (m: Record<string, string[] | typeof REJECT>) =>
    Object.fromEntries(Object.entries(m).map(([e, v]) => [byExpr(e), v])) as Record<
      string,
      string[] | typeof REJECT
    >;

  it('covers every probe in the table', () => {
    expect(PROBES.map((p) => p.expression).sort()).toEqual(Object.keys(ours).sort());
  });

  it('agrees everywhere except where we deliberately reject what TaskRouter accepts', async () => {
    const r = await verifyTask(dataFor('chatCapacityFull'), hand({ ...SEEDED, ...asKeys(ours) }), {
      probes: true,
    });
    expect(r.agrees).toBe(true); // probes never affect the main verdict
    const outcomes = Object.fromEntries(r.probes!.map((p) => [p.expression, p.outcome]));
    expect(outcomes['friendly_name <- ["ann", "ben"]']).toBe('we_reject');
    expect(r.probes!.filter((p) => p.outcome === 'we_reject')).toHaveLength(1);
    expect(r.probes!.find((p) => p.expression === 'NOT friendly_name == "x"')).toMatchObject({
      outcome: 'agree',
      detail: 'Both reject it.',
    });
    expect(r.probes!.filter((p) => !['we_reject', 'agree'].includes(p.outcome))).toEqual([]);
  });

  it('would expose a change in TaskRouter: != on a missing attribute becoming false', async () => {
    const answers = asKeys({ ...ours, 'zz_missing != "x"': [] });
    const r = await verifyTask(dataFor('chatCapacityFull'), hand({ ...SEEDED, ...answers }), {
      probes: true,
    });
    const p = r.probes!.find((x) => x.expression === 'zz_missing != "x"')!;
    expect(p.outcome).toBe('disagree');
    expect(p.label).toMatch(/Missing attribute: != is true/);
    expect(p.onlyOurs).toHaveLength(6);
  });

  it('flags a probe our grammar accepts but TaskRouter refuses', async () => {
    const answers = asKeys({ ...ours, 'friendly_name = friendly_name': REJECT });
    const r = await verifyTask(dataFor('chatCapacityFull'), hand({ ...SEEDED, ...answers }), {
      probes: true,
    });
    expect(r.probes!.find((x) => x.expression === 'friendly_name = friendly_name')).toMatchObject({
      outcome: 'twilio_rejected',
    });
  });
});

describe('twilioWorkerLister', () => {
  const make = (impl: (opts: unknown) => Promise<{ sid: string }[]>) =>
    ({
      taskrouter: { v1: { workspaces: () => ({ workers: { list: impl } }) } },
    }) as unknown as Twilio;

  it('passes the filter through with a page size and returns SIDs', async () => {
    const seen: unknown[] = [];
    const lister = twilioWorkerLister(
      make(async (o) => {
        seen.push(o);
        return [{ sid: 'WK1' }, { sid: 'WK2' }];
      }),
      'WS1',
    );
    expect(await lister.list({ targetWorkersExpression: 'a == 1' })).toEqual(['WK1', 'WK2']);
    expect(seen).toEqual([{ targetWorkersExpression: 'a == 1', pageSize: 100 }]);
  });

  it('turns HTTP 400 into ExpressionRejected and rethrows everything else', async () => {
    const rejecting = twilioWorkerLister(
      make(async () => Promise.reject(Object.assign(new Error('bad expression'), { status: 400 }))),
      'WS1',
    );
    await expect(rejecting.list({ targetWorkersExpression: '??' })).rejects.toBeInstanceOf(
      ExpressionRejected,
    );
    const failing = twilioWorkerLister(
      make(async () => Promise.reject(Object.assign(new Error('boom'), { status: 500 }))),
      'WS1',
    );
    await expect(failing.list({})).rejects.toThrow('boom');
  });
});

describe('handleRoutingVerify', () => {
  const taskSid = 'WT0123456789abcdef0123456789abcdef';
  const deps = (over = {}) => ({
    validateToken: async () => ({ valid: true, roles: ['supervisor'] }),
    client: fakeClient(dataFor('chatCapacityFull')).client,
    workspaceSid: 'WSdemo',
    lister: hand(SEEDED),
    now: () => new Date('2026-12-04T11:00:00Z'),
    ...over,
  });

  it('returns the verification for a supervisor, without looking up channels', async () => {
    const client = fakeClient(dataFor('chatCapacityFull'));
    const r = await handleRoutingVerify({ Token: 't', taskSid }, deps({ client: client.client }));
    expect(r.status).toBe(200);
    expect((r.body as { agrees: boolean }).agrees).toBe(true);
    expect(client.stats.channelLookups).toBe(0);
  });

  it('runs probes only when asked', async () => {
    const withProbes = await handleRoutingVerify(
      { Token: 't', taskSid, probes: 'true' },
      deps({ lister: { list: async () => [] } }),
    );
    expect(withProbes.status).toBe(200);
    expect((withProbes.body as { probes: unknown[] }).probes).toHaveLength(PROBES.length);
  });

  it.each([
    [{ Token: undefined }, 401],
    [{ Token: 't', taskSid: 'bad' }, 400],
  ])('rejects %j with %i', async (ev, status) => {
    const r = await handleRoutingVerify({ taskSid, ...ev } as never, deps());
    expect(r.status).toBe(status);
  });

  it('requires the supervisor or admin role', async () => {
    const r = await handleRoutingVerify(
      { Token: 't', taskSid },
      deps({ validateToken: async () => ({ valid: true, roles: ['agent'] }) }),
    );
    expect(r.status).toBe(403);
  });

  it('maps failures to supervisor-friendly errors', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await handleRoutingVerify(
      { Token: 't', taskSid },
      deps({ lister: { list: async () => Promise.reject(new Error('internal detail')) } }),
    );
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('internal detail');
    spy.mockRestore();
  });
});
