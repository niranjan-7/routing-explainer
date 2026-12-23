import type { Twilio } from 'twilio';
import type { WorkflowConfiguration } from '../../scripts/lib/demo-plan';
import { handleRoutingTryPast, type HandlerDeps } from '../src/handler';
import { parseDays, tryPast, type PastData, type PastTask } from '../src/trypast';
import type { ErrorBody, TryPastResponse } from '../src/types';
import { queueSid } from './fixtures';
import { demoOverview } from './overview-fixtures';

const NOW = new Date('2026-12-23T12:00:00Z');
const WW = 'WW' + '1'.repeat(32);
const KINDS: Record<string, PastTask['attributes']> = {
  billing: { required_skill: 'billing' },
  gold: { customer_tier: 'gold' },
  french: { language: 'fr' },
  other: { language: 'en' },
};

/** `counts` tasks of each kind, newest first, each with an attribute no rule reads. */
function past(counts: Partial<Record<keyof typeof KINDS, number>>): PastData {
  const d = demoOverview();
  let n = 0;
  return {
    queues: d.queues,
    activities: d.activities,
    workers: d.workers,
    workflow: { sid: WW, ...d.workflows.WW1! },
    tasks: Object.entries(counts).flatMap(([kind, c]) =>
      Array.from({ length: c ?? 0 }, () => ({
        sid: `WT_${kind}_${n}`,
        createdMs: NOW.getTime() - n++ * 1000,
        attributes: { ...KINDS[kind], email: `customer${n}@example.test` },
      })),
    ),
    complete: true,
  };
}
const saved = () => JSON.parse(past({}).workflow.configuration) as WorkflowConfiguration;
const filters = (c: WorkflowConfiguration) => c.task_routing.filters;
function run(data: PastData, edit: (c: WorkflowConfiguration) => unknown, clock?: () => number) {
  const c = saved();
  edit(c);
  const trial = { workflowSid: WW, configuration: JSON.stringify(c) };
  return tryPast(data, trial, 7, NOW, clock);
}

describe('tryPast', () => {
  it('groups tasks that change in the same way and only counts the others', () => {
    const r = run(past({ billing: 12, gold: 3, other: 5 }), (c) => {
      filters(c)[0]!.targets = [{ queue: queueSid('general') }];
    });
    expect(r).toMatchObject({ tried: 20, first: 12, later: 0, unchanged: 8, complete: true });
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toMatchObject({
      change: 'first',
      count: 12,
      exampleSid: 'WT_billing_0', // the newest
      before: {
        filterName: 'Billing',
        steps: [
          { queueName: 'Billing', matchingWorkers: 0, timeoutSeconds: 3600 },
          { queueName: 'General', matchingWorkers: 0 },
        ],
      },
      after: { filterName: 'Billing', steps: [{ queueName: 'General', matchingWorkers: 4 }] },
    });
  });

  it('counts a change after the first step, or in when it is left, as later', () => {
    const later = (edit: (c: WorkflowConfiguration) => unknown) => {
      const { first, later: n } = run(past({ gold: 2 }), edit);
      return [first, n];
    };
    expect(later((c) => (filters(c)[2]!.targets[0]!.timeout = 60))).toEqual([0, 2]);
    expect(later((c) => (filters(c)[2]!.targets[0]!.skip_if = '1 == 1'))).toEqual([0, 2]);
    expect(later((c) => filters(c)[2]!.targets.pop())).toEqual([0, 2]);
    expect(later((c) => (filters(c)[2]!.targets[0]!.expression = 'worker.level >= 9'))).toEqual([
      2, 0,
    ]);
  });

  it('finds no difference in a rename, a harmless reorder or a rule meaning the same', () => {
    const data = past({ billing: 1, gold: 1, french: 1, other: 1 });
    for (const edit of [
      (c: WorkflowConfiguration) => (filters(c)[0]!.filter_friendly_name = 'Money'),
      (c: WorkflowConfiguration) => filters(c).reverse(),
      (c: WorkflowConfiguration) => (filters(c)[2]!.targets[0]!.expression = 'worker.level > 3'),
    ])
      expect(run(data, edit)).toMatchObject({ unchanged: 4, groups: [] });
  });

  it('does not depend on who is available now', () => {
    const edit = (c: WorkflowConfiguration) => (c.task_routing.default_filter.queue = 'TQ_vip');
    const data = past({ french: 1, other: 1 });
    const offline = {
      ...data,
      workers: data.workers.map((w) => ({ ...w, activitySid: 'WA_off', activityName: 'Offline' })),
    };
    expect(run(offline, edit)).toEqual(run(data, edit));
  });

  it('shows tasks nothing takes any more', () => {
    const r = run(
      past({ other: 2 }),
      (c) => delete (c.task_routing as object as { default_filter?: 1 }).default_filter,
    );
    expect(r.groups[0]).toMatchObject({
      change: 'first',
      before: { filterName: null, isDefault: true },
      after: { filterName: null, isDefault: false, steps: [] },
    });
    expect(r.newFindings.map((f) => f.rule)).toEqual(['missing_default_filter']);
  });

  it('says when there was no time to compare them all', () => {
    let t = 0;
    const r = run(
      past({ billing: 5, gold: 5 }),
      () => undefined,
      () => (t += 2500),
    );
    expect(r).toMatchObject({ tried: 5, complete: false }); // alike tasks need no extra time
  });

  it('returns no attributes', () => {
    const r = run(past({ billing: 2 }), (c) => filters(c).shift());
    expect(r.first).toBe(2);
    expect(JSON.stringify(r)).not.toContain('example.test');
  });

  it('stays within the time a Function has when every task and 500 workers differ', () => {
    const d = past({ gold: 4000 });
    d.tasks.forEach((t, i) => (t.attributes.min_level = i));
    const base = d.workers[0]!;
    for (let i = 0; i < 500; i++)
      d.workers.push({
        ...base,
        sid: `WK_x${i}`,
        attributes: { ...base.attributes, skills: ['vip'], level: i },
      });
    const t0 = Date.now();
    const r = run(
      d,
      (c) => (filters(c)[2]!.targets[0]!.expression = 'worker.level >= task.min_level'),
    );
    const ms = Date.now() - t0;
    if (process.env.TIMING) console.log('trypast ms', ms, 'tried', r.tried);
    expect(r.tried).toBeGreaterThan(0);
    expect(ms).toBeLessThan(6000);
  });
});

describe('handleRoutingTryPast', () => {
  function setup(o: { full?: boolean; roles?: string[]; gone?: boolean } = {}) {
    const d = past({ billing: 3 });
    const queries: { startDate: Date; endDate: Date; workflowSid: string }[] = [];
    const ws = {
      taskQueues: { list: async () => d.queues },
      activities: { list: async () => d.activities },
      workers: {
        list: async () =>
          d.workers.map((w) => ({ ...w, attributes: JSON.stringify(w.attributes) })),
      },
      workflows: () => ({
        fetch: async () => {
          if (o.gone) throw Object.assign(new Error('x'), { status: 404 });
          return d.workflow;
        },
      }),
      events: {
        list: async (q: (typeof queries)[number] & { limit: number }) => {
          queries.push(q);
          // The same event on a boundary comes back in two parts.
          const found = queries.length <= 2 ? d.tasks : [];
          return (o.full ? Array.from({ length: q.limit }, () => d.tasks[0]!) : found).map((t) => ({
            eventType: 'task.created',
            eventDate: new Date(t.createdMs),
            eventDateMs: t.createdMs,
            eventData: { task_sid: t.sid, task_attributes: JSON.stringify(t.attributes) },
          }));
        },
      },
    };
    const deps: HandlerDeps = {
      validateToken: async () => ({ valid: true, roles: o.roles ?? ['supervisor'] }),
      client: { taskrouter: { v1: { workspaces: () => ws } } } as unknown as Twilio,
      workspaceSid: 'WSdemo',
      now: () => NOW,
    };
    const c = saved();
    filters(c).shift();
    const event = { Token: 't', workflowSid: WW, configuration: JSON.stringify(c), days: '7' };
    return { deps, queries, event };
  }

  it('reads the whole period in parts and counts every task once', async () => {
    const { deps, queries, event } = setup();
    const r = await handleRoutingTryPast(event, deps);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ tried: 3, first: 3, complete: true, days: 7 });
    const oldest = Math.min(...queries.map((q) => q.startDate.getTime()));
    const covered = queries.reduce((n, q) => n + q.endDate.getTime() - q.startDate.getTime(), 0);
    expect(NOW.getTime() - oldest).toBe(7 * 86_400_000);
    expect(covered).toBe(7 * 86_400_000);
    expect(queries.every((q) => q.workflowSid === WW)).toBe(true);
  });

  it('says when a part was cut off', async () => {
    const { deps, event } = setup({ full: true });
    expect(((await handleRoutingTryPast(event, deps)).body as TryPastResponse).complete).toBe(
      false,
    );
  });

  it('refuses other periods, missing workflows and agents', async () => {
    expect(() => parseDays('31')).toThrow('Choose one of the listed periods.');
    expect(() => parseDays(undefined)).toThrow();
    const gone = setup({ gone: true });
    const r = await handleRoutingTryPast(gone.event, gone.deps);
    expect([r.status, (r.body as ErrorBody).error.message]).toEqual([
      400,
      'This workflow no longer exists.',
    ]);
    const agent = setup({ roles: ['agent'] });
    expect((await handleRoutingTryPast(agent.event, agent.deps)).status).toBe(403);
  });
});
