import type { Twilio } from 'twilio';
import type { WorkflowConfiguration } from '../../scripts/lib/demo-plan';
import type { OverviewData } from '../src/data';
import { handleRoutingTryWorkflow, handleRoutingWorkflows, type HandlerDeps } from '../src/handler';
import { parseTrial, tryCandidates, tryWorkflow } from '../src/tryworkflow';
import type { ErrorBody, TryWorkflowResponse } from '../src/types';
import { queueSid } from './fixtures';
import { demoOverview } from './overview-fixtures';

const NOW = new Date('2026-12-04T11:00:00Z');
const WW = 'WW' + '1'.repeat(32);

function demo(): OverviewData {
  const d = demoOverview();
  d.workflows = { [WW]: d.workflows.WW1! };
  d.tasks.forEach((t) => (t.workflowSid = WW));
  // As the Function would look them up: every available worker has a record.
  for (const w of d.workers)
    d.channels[w.sid] ??= { chat: { assigned: 0, configured: 1, available: true } };
  return d;
}

const saved = (): WorkflowConfiguration =>
  JSON.parse(demo().workflows[WW]!.configuration) as WorkflowConfiguration;

function run(edit: (c: WorkflowConfiguration) => void, d = demo()) {
  const c = saved();
  edit(c);
  return tryWorkflow(d, { workflowSid: WW, configuration: JSON.stringify(c) }, NOW);
}
const changes = (r: TryWorkflowResponse) =>
  Object.fromEntries(r.tasks.map((t) => [t.sid.replace('WT_', ''), t.change]));
const NONE = {
  noSkillMatch: 'none',
  allOffline: 'none',
  chatCapacityFull: 'none',
  wrongChannel: 'none',
  backlog: 'none',
};
const filters = (c: WorkflowConfiguration) => c.task_routing.filters;

describe('tryWorkflow', () => {
  it('finds no difference without an edit, a rename or a reorder that decides nothing', () => {
    expect(changes(run(() => undefined))).toEqual(NONE);
    expect(changes(run((c) => (filters(c)[0]!.filter_friendly_name = 'Money')))).toEqual(NONE);
    expect(changes(run((c) => filters(c).reverse()))).toEqual(NONE);
  });

  it('shows a task moving to another queue, and leaves the others alone', () => {
    const r = run((c) => {
      filters(c)[0]!.targets = [{ queue: queueSid('general') }];
    });
    expect(changes(r)).toEqual({ ...NONE, noSkillMatch: 'now' });
    expect(r.tasks[0]).toMatchObject({
      ageSeconds: 300, // the real age, though the task is tried as new
      before: { filterName: 'Billing', step: 1, queueName: 'Billing', cause: 'no_match' },
      after: { filterName: 'Billing', step: 1, queueName: 'General', cause: 'at_capacity' },
    });
    expect(r.tasks[0]!.before.matchingWorkers).toBe(0);
    expect(r.tasks[0]!.after).toMatchObject({ matchingWorkers: 4, eligibleWorkers: 0 });
  });

  it('counts steps inside their own filter', () => {
    const { before } = run(() => undefined).tasks.find((t) => t.sid === 'WT_allOffline')!;
    expect(before).toMatchObject({ filterName: 'Language', step: 2, queueName: 'General' });
  });

  it('separates what changes now from what changes only if the task keeps waiting', () => {
    expect(changes(run((c) => (filters(c)[2]!.targets[1]!.timeout = 60)))).toEqual({
      ...NONE,
      backlog: 'later',
    });
    expect(changes(run((c) => (filters(c)[2]!.targets[0]!.expression = '1 == 1')))).toEqual({
      ...NONE,
      backlog: 'none', // only dev is in the VIP queue, and dev matched already
    });
  });

  it('says when a task would have nowhere to go', () => {
    const r = run((c) => delete (c.task_routing as { default_filter?: unknown }).default_filter);
    const t = r.tasks.find((x) => x.sid === 'WT_chatCapacityFull')!;
    expect(t.change).toBe('now');
    expect(t.after).toMatchObject({
      step: null,
      cause: 'no_step',
      summary: 'No filter takes this task, and there is no default filter.',
    });
    expect(r.newFindings.map((f) => f.rule)).toEqual(['missing_default_filter']);
  });

  it('reports only mistakes the edit adds, even if it renumbers the steps', () => {
    const d = demo();
    const before = run(() => undefined, d).newFindings;
    expect(before).toEqual([]);
    const r = run((c) => {
      filters(c).unshift({
        filter_friendly_name: 'Broken',
        expression: "language = = 'x'",
        targets: [{ queue: queueSid('general') }],
      });
    }, d);
    expect(r.newFindings.map((f) => f.rule)).toEqual(['broken_expression']);
  });

  it('ignores tasks of other workflows', () => {
    const d = demo();
    d.tasks[0]!.workflowSid = 'WW_other';
    expect(run(() => undefined, d).tasks).toHaveLength(4);
  });

  it('asks for the capacity of workers who only match after the edit', () => {
    const d = demo();
    d.tasks = d.tasks.filter((t) => t.sid === 'WT_noSkillMatch');
    const text = (edit: (c: WorkflowConfiguration) => void) => {
      const c = saved();
      edit(c);
      return { workflowSid: WW, configuration: JSON.stringify(c) };
    };
    expect(
      tryCandidates(
        d,
        text(() => undefined),
      ),
    ).toEqual([]);
    expect(
      tryCandidates(
        d,
        text((c) => (filters(c)[0]!.targets = [{ queue: queueSid('general') }])),
      ).sort(),
    ).toEqual(['WK_ann', 'WK_ben']);
  });

  it('returns no attributes', () => {
    expect(JSON.stringify(run(() => undefined))).not.toContain('example.test');
  });

  it('handles 200 tasks and 500 workers within the time a Function has', () => {
    const d = demo();
    const base = d.workers.find((w) => w.friendlyName === 'ben')!;
    for (let i = 0; i < 500; i++)
      d.workers.push({ ...base, sid: `WK_x${i}`, friendlyName: `w${i}` });
    d.tasks = Array.from({ length: 200 }, (_x, i) => ({ ...d.tasks[i % 5]!, sid: `WT_${i}` }));
    const t0 = Date.now();
    const trial = { workflowSid: WW, configuration: JSON.stringify(saved()) };
    tryCandidates(d, trial);
    expect(tryWorkflow(d, trial, NOW).tasks).toHaveLength(200);
    const ms = Date.now() - t0;
    if (process.env.TIMING) console.log('tryworkflow ms', ms);
    expect(ms).toBeLessThan(8000);
  });
});

describe('parseTrial', () => {
  it.each([
    ['WW1', '{}', 'Choose the workflow'],
    [WW, undefined, 'Change something'],
    [WW, 'x'.repeat(200_001), 'too large'],
    [WW, '{oops', 'not readable'],
    [WW, 'null', 'not readable'],
    [WW, '{"task_routing":{"filters":[null]}}', 'not readable'],
    [WW, '{"task_routing":{"filters":{}}}', 'not readable'],
  ])('refuses %s %#', (sid, text, message) => {
    expect(() => parseTrial(sid, text)).toThrow(message);
  });
});

describe('the Functions', () => {
  function setup(roles = ['supervisor']) {
    const d = demo();
    const listed: unknown[] = [];
    const ws = {
      taskQueues: { list: async () => d.queues },
      activities: { list: async () => d.activities },
      workflows: {
        list: async () => Object.entries(d.workflows).map(([sid, w]) => ({ sid, ...w })),
      },
      tasks: {
        list: async (o: unknown) => {
          listed.push(o);
          return d.tasks.map((t) => ({
            sid: t.sid,
            attributes: JSON.stringify(t.attributes),
            assignmentStatus: t.assignmentStatus,
            taskChannelUniqueName: t.channel,
            age: t.ageSeconds,
            priority: t.priority,
            dateCreated: new Date(t.dateCreated),
            taskQueueSid: t.queueSid,
            taskQueueFriendlyName: t.queueName,
            workflowSid: t.workflowSid,
          }));
        },
      },
      workers: Object.assign(
        (sid: string) => ({
          workerChannels: {
            list: async () =>
              Object.entries(d.channels[sid] ?? {}).map(([name, c]) => ({
                taskChannelUniqueName: name,
                assignedTasks: c.assigned,
                configuredCapacity: c.configured,
                available: c.available,
              })),
          },
        }),
        {
          list: async () =>
            d.workers.map((w) => ({ ...w, attributes: JSON.stringify(w.attributes) })),
        },
      ),
    };
    const deps: HandlerDeps = {
      validateToken: async () => ({ valid: true, roles }),
      client: { taskrouter: { v1: { workspaces: () => ws } } } as unknown as Twilio,
      workspaceSid: 'WSdemo',
      now: () => NOW,
    };
    return { deps, listed };
  }

  it('lists the workflows and queues, and nothing else about them', async () => {
    const r = await handleRoutingWorkflows({ Token: 't' }, setup().deps);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ workflows: [{ sid: WW, friendlyName: 'Demo routing' }] });
    expect((r.body as { queues: object[] }).queues[0]).toEqual({
      sid: 'TQ_billing',
      friendlyName: 'Billing',
    });
  });

  it('reads only the tasks of the edited workflow and compares both versions', async () => {
    const { deps, listed } = setup();
    const c = saved();
    filters(c)[0]!.targets = [{ queue: queueSid('general') }];
    const event = { Token: 't', workflowSid: WW, configuration: JSON.stringify(c) };
    const r = await handleRoutingTryWorkflow(event, deps);
    expect(r.status).toBe(200);
    expect(changes(r.body as TryWorkflowResponse)).toEqual({ ...NONE, noSkillMatch: 'now' });
    expect(listed).toEqual([expect.objectContaining({ workflowSid: WW })]);
  });

  it('explains a workflow that is gone or unreadable', async () => {
    const { deps } = setup();
    const gone = {
      Token: 't',
      workflowSid: 'WW' + '2'.repeat(32),
      configuration: '{"task_routing":{}}',
    };
    const r = await handleRoutingTryWorkflow(gone, deps);
    expect(r.status).toBe(400);
    expect((r.body as ErrorBody).error.message).toBe('This workflow no longer exists.');
  });

  it('needs the supervisor or admin role', async () => {
    const { deps } = setup(['agent']);
    expect((await handleRoutingTryWorkflow({ Token: 't' }, deps)).status).toBe(403);
    expect((await handleRoutingWorkflows({ Token: 't' }, deps)).status).toBe(403);
  });
});
