import type { Twilio } from 'twilio';
import type { WorkflowConfiguration } from '../../scripts/lib/demo-plan';
import type { OverviewData } from '../src/data';
import { handleRoutingMap, type HandlerDeps } from '../src/handler';
import { workflowMap } from '../src/map';
import type { ErrorBody } from '../src/types';
import { demoOverview } from './overview-fixtures';

const NOW = new Date('2026-12-04T11:00:00Z');
const WW = 'WW' + '1'.repeat(32);

function demo(edit: (c: WorkflowConfiguration) => unknown = () => undefined): OverviewData {
  const d = demoOverview();
  const c = JSON.parse(d.workflows.WW1!.configuration) as WorkflowConfiguration;
  edit(c);
  d.workflows = { [WW]: { friendlyName: 'Demo routing', configuration: JSON.stringify(c) } };
  d.tasks.forEach((t) => (t.workflowSid = WW));
  return d;
}

describe('workflowMap', () => {
  it('puts every waiting task on its step', () => {
    const m = workflowMap(demo(), WW, NOW);
    expect(m).toMatchObject({ workflowName: 'Demo routing', waiting: 5, elsewhere: 0 });
    expect(m.filters.map((f) => [f.name, f.steps.map((s) => [s.queueName, s.waiting])])).toEqual([
      [
        'Billing',
        [
          ['Billing', 1],
          ['General', 0],
        ],
      ],
      [
        'Language',
        [
          ['French', 0],
          ['General', 1],
        ],
      ], // the French step was skipped
      [
        'VIP',
        [
          ['VIP', 1],
          ['VIP', 0],
        ],
      ],
      ['Default filter', [['General', 2]]],
    ]);
  });

  it('describes each step', () => {
    const [, language, , last] = workflowMap(demo(), WW, NOW).filters;
    expect(language).toMatchObject({ expression: "language == 'fr' OR language == 'de'" });
    expect(language!.steps[0]).toEqual({
      queueName: 'French',
      workers: 1,
      availableWorkers: 0,
      rule: 'task.language IN worker.languages',
      skipIf: 'workers.available == 0',
      timeoutSeconds: 1800,
      waiting: 0,
      oldestSeconds: null,
    });
    expect(last).toMatchObject({ isDefault: true, expression: null });
    expect(last!.steps[0]).toMatchObject({ workers: 4, availableWorkers: 2, oldestSeconds: 300 });
  });

  it('finds the step of a task that fell through to another filter', () => {
    const d = demo((c) => {
      c.task_routing.filters[1]!.targets.pop(); // only the skipped French step is left
    });
    const m = workflowMap(d, WW, NOW);
    expect(m.filters[1]!.steps.map((s) => s.waiting)).toEqual([0]);
    expect(m.filters[3]!.steps[0]!.waiting).toBe(3);
  });

  it('follows inherited queues, and marks queues that do not exist', () => {
    const d = demo((c) => {
      delete (c.task_routing.filters[2]!.targets[1] as { queue?: string }).queue;
      c.task_routing.filters[0]!.targets[0]!.queue = 'WQ_gone';
    });
    const { filters } = workflowMap(d, WW, NOW);
    expect(filters[2]!.steps[1]!.queueName).toBe('VIP');
    expect(filters[0]!.steps[0]).toMatchObject({ queueName: null, workers: 0 });
  });

  it('counts tasks that are on no step, and leaves other workflows out', () => {
    const d = demo((c) => delete (c.task_routing as { default_filter?: unknown }).default_filter);
    d.tasks[0]!.workflowSid = 'WW_other';
    const m = workflowMap(d, WW, NOW);
    expect(m).toMatchObject({ waiting: 4, elsewhere: 2 });
    expect(m.filters).toHaveLength(3);
  });

  it('returns no attributes', () => {
    expect(JSON.stringify(workflowMap(demo(), WW, NOW))).not.toContain('example.test');
  });
});

describe('handleRoutingMap', () => {
  const setup = (configuration?: string, roles = ['supervisor']) => {
    const d = demo();
    if (configuration) d.workflows[WW]!.configuration = configuration;
    const listed: unknown[] = [];
    const ws = {
      taskQueues: { list: async () => d.queues },
      activities: { list: async () => d.activities },
      workflows: {
        list: async () => Object.entries(d.workflows).map(([sid, w]) => ({ sid, ...w })),
      },
      tasks: { list: async (q: unknown) => (listed.push(q), []) },
      workers: { list: async () => [] },
    };
    const deps: HandlerDeps = {
      validateToken: async () => ({ valid: true, roles }),
      client: { taskrouter: { v1: { workspaces: () => ws } } } as unknown as Twilio,
      workspaceSid: 'WSdemo',
      now: () => NOW,
    };
    return { deps, listed };
  };
  const message = (r: { body: unknown }) => (r.body as ErrorBody).error.message;

  it('reads only the tasks of the chosen workflow', async () => {
    const { deps, listed } = setup();
    const r = await handleRoutingMap({ Token: 't', workflowSid: WW }, deps);
    expect(r).toMatchObject({ status: 200, body: { waiting: 0 } });
    expect(listed).toEqual([expect.objectContaining({ workflowSid: WW })]);
  });

  it('explains what is wrong', async () => {
    const at = async (sid: string, config?: string) =>
      message(await handleRoutingMap({ Token: 't', workflowSid: sid }, setup(config).deps));
    expect(await at('WW1')).toBe('Choose a workflow.');
    expect(await at('WW' + '2'.repeat(32))).toBe('This workflow no longer exists.');
    expect(await at(WW, '{oops')).toBe('The workflow configuration can’t be read.');
    const agent = await handleRoutingMap(
      { Token: 't', workflowSid: WW },
      setup(undefined, ['agent']).deps,
    );
    expect(agent.status).toBe(403);
  });
});
