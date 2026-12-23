import { parse } from '@routing-explainer/expr';
import type { Twilio } from 'twilio';
import { gaps, needsOf, type GapsData } from '../src/gaps';
import { handleRoutingGaps, type HandlerDeps } from '../src/handler';
import type { GapsResponse, JsonValue } from '../src/types';
import { demoOverview } from './overview-fixtures';

const NOW = new Date('2026-12-23T12:00:00Z');
const KINDS: Record<string, Record<string, JsonValue>> = {
  billing: { required_skill: 'billing' }, // nobody
  french: { language: 'fr' }, // only fay
  gold: { customer_tier: 'gold' }, // only dev
  other: { language: 'en' }, // four support workers
};

function data(counts: Partial<Record<keyof typeof KINDS, number>>): GapsData {
  const d = demoOverview();
  let n = 0;
  return {
    queues: d.queues,
    activities: d.activities,
    workers: d.workers,
    workflows: [{ sid: 'WW1', ...d.workflows.WW1! }],
    tasks: Object.entries(counts).flatMap(([kind, c]) =>
      Array.from({ length: c ?? 0 }, (_x, i) => ({
        sid: `WT_${kind}_${i}`,
        createdMs: NOW.getTime() - n++ * 1000,
        attributes: { ...KINDS[kind], email: `customer${n}@example.test` },
        workflowSid: 'WW1',
      })),
    ),
    canceled: new Set(),
    complete: true,
  };
}
const skill = (r: GapsResponse, value: string) => r.skills.find((s) => s.value === value);

describe('gaps', () => {
  it('lists tasks that at most two workers can take, those nobody can take first', () => {
    const d = data({ gold: 5, billing: 2, other: 9 });
    d.canceled = new Set(['WT_billing_0', 'WT_gold_1', 'WT_other_1', 'WT_unknown']);
    const r = gaps(d, 7, NOW);
    expect(r).toMatchObject({ tasks: 16, reach: { nobody: 2, one: 5, two: 0 }, complete: true });
    expect(r.groups).toMatchObject([
      {
        tasks: 2,
        canceled: 1,
        workflowName: 'Demo routing',
        filterName: 'Billing',
        workers: [],
        exampleSid: 'WT_billing_0',
        steps: [
          { rule: '(skills HAS "billing") AND ("billing" IN skills)', matchingWorkers: 0 },
          { queueName: 'General', matchingWorkers: 0 },
        ],
      },
      { tasks: 5, canceled: 1, filterName: 'VIP', workers: ['dev'] },
    ]);
  });

  it('counts a task as covered if anyone matches any of its steps', () => {
    const r = gaps(data({ french: 3 }), 7, NOW);
    expect(r.reach).toEqual({ nobody: 0, one: 3, two: 0 });
    expect(r.groups[0]!.workers).toEqual(['fay']);
  });

  it('compares how often a skill is asked for with who has it', () => {
    const r = gaps(data({ billing: 2, gold: 5, other: 9 }), 7, NOW);
    expect(r.skills[0]).toEqual({
      attribute: 'skills',
      op: 'HAS',
      value: 'billing',
      tasks: 2,
      workers: 0,
    });
    expect(skill(r, 'vip')).toMatchObject({ tasks: 5, workers: 1 });
    // Billing tasks reach General too: a skill counts once per task, whatever the step.
    expect(skill(r, 'support')).toMatchObject({ tasks: 11, workers: 4 });
    expect(r.skills.find((s) => s.attribute === 'level')).toMatchObject({ op: '>=', value: 4 });
  });

  it('lists a number written as text once, unless other workers have it', () => {
    const d = data({ gold: 3 });
    const config = JSON.parse(d.workflows[0]!.configuration);
    config.task_routing.filters[2].targets[1].expression = 'worker.level >= "4"';
    d.workflows[0]!.configuration = JSON.stringify(config);
    const levels = () => gaps(d, 7, NOW).skills.filter((s) => s.attribute === 'level');
    expect(levels()).toMatchObject([{ tasks: 3, workers: 2 }]); // each task once
    d.workers[0]!.attributes.level = '10'; // text: "10" comes before "4", the number 10 does not
    expect(levels().map((s) => s.workers)).toEqual([2, 3]);
  });

  it('does not depend on who is available', () => {
    const d = data({ gold: 1, other: 1 });
    const off = { ...d, workers: d.workers.map((w) => ({ ...w, activitySid: 'WA_off' })) };
    expect(gaps(off, 7, NOW)).toEqual(gaps(d, 7, NOW));
  });

  it('leaves out tasks whose workflow is gone or unreadable', () => {
    const d = data({ gold: 3 });
    d.tasks[0]!.workflowSid = 'WW_gone';
    d.tasks[1]!.workflowSid = 'WW_bad';
    d.workflows.push({ sid: 'WW_bad', friendlyName: 'Bad', configuration: '{oops' });
    d.workflows.push({ sid: 'WW_odd', friendlyName: 'Odd', configuration: '{}' });
    d.tasks.push({ ...d.tasks[2]!, sid: 'WT_odd', workflowSid: 'WW_odd' });
    expect(gaps(d, 7, NOW)).toMatchObject({ tasks: 1, leftOut: 3, complete: true });
  });

  it('says when there was no time for all of them', () => {
    let t = 0;
    const r = gaps(data({ gold: 4, billing: 4 }), 7, NOW, () => (t += 2500));
    expect(r).toMatchObject({ tasks: 4, complete: false });
  });

  it('returns only attributes the rules read', () => {
    expect(JSON.stringify(gaps(data({ billing: 2 }), 7, NOW))).not.toContain('example.test');
  });

  it('stays within the time a Function has when every task and 500 workers differ', () => {
    const d = data({ gold: 4000 });
    const config = JSON.parse(d.workflows[0]!.configuration);
    config.task_routing.filters[2].targets[0].expression = 'worker.level >= task.min_level';
    d.workflows[0]!.configuration = JSON.stringify(config);
    d.tasks.forEach((t, i) => (t.attributes.min_level = i));
    const base = d.workers[0]!;
    for (let i = 0; i < 500; i++)
      d.workers.push({
        ...base,
        sid: `WK_x${i}`,
        attributes: { ...base.attributes, skills: ['vip'], level: i },
      });
    const t0 = Date.now();
    const r = gaps(d, 7, NOW);
    const ms = Date.now() - t0;
    if (process.env.TIMING) console.log('gaps ms', ms, 'counted', r.tasks);
    expect(r.tasks).toBeGreaterThan(0);
    expect(r.skills.length).toBeLessThanOrEqual(50);
    expect(ms).toBeLessThan(7000);
  });
});

describe('needsOf', () => {
  const task = { lang: 'fr', tags: ['a', 'b'], n: 3 };
  it.each<[string, 'worker' | 'strict', string[]]>([
    ['skills HAS "x" AND level >= 4', 'worker', ['skills HAS "x"', 'level >= 4']],
    ['skills HAS "x" OR level >= 4', 'worker', []],
    ['a == 1 AND (b == 2 OR c == 3)', 'worker', ['a == 1']],
    ['task.lang IN worker.languages', 'strict', ['languages HAS "fr"']],
    ['task.n <= worker.contact.level', 'strict', ['contact.level >= 3']],
    ['worker.region IN ["x", "y"]', 'strict', ['region IN ["x","y"]']],
    ['worker.region IN task.tags', 'strict', ['region IN ["a","b"]']],
    ['worker.skills HAS task.missing', 'strict', []],
    ['worker.skills HAS task.tags', 'strict', []],
    ['worker.friendly_name == task.lang', 'strict', []],
    ['skills != "x" AND skills NOT IN ["y"]', 'worker', []],
    ['1 == 1', 'worker', []],
    ['certified', 'worker', ['certified == true']],
  ])('%s', (text, bare, expected) => {
    const found = needsOf(parse(text), bare, task);
    expect(found.map((n) => `${n.attribute} ${n.op} ${JSON.stringify(n.value)}`)).toEqual(expected);
  });
});

describe('handleRoutingGaps', () => {
  function setup(roles = ['supervisor']) {
    const d = data({ billing: 2, gold: 1 });
    const seen: string[] = [];
    const ws = {
      taskQueues: { list: async () => d.queues },
      activities: { list: async () => d.activities },
      workflows: { list: async () => d.workflows },
      workers: {
        list: async () =>
          d.workers.map((w) => ({ ...w, attributes: JSON.stringify(w.attributes) })),
      },
      events: {
        list: async (q: { eventType: string }) => {
          const first = !seen.includes(q.eventType);
          seen.push(q.eventType);
          const some = q.eventType === 'task.canceled' ? d.tasks.slice(0, 1) : d.tasks;
          return (first ? some : []).map((t) => ({
            eventType: q.eventType,
            eventDate: new Date(t.createdMs),
            eventDateMs: t.createdMs,
            eventData: {
              task_sid: t.sid,
              workflow_sid: t.workflowSid,
              task_attributes: JSON.stringify(t.attributes),
            },
          }));
        },
      },
    };
    const deps: HandlerDeps = {
      validateToken: async () => ({ valid: true, roles }),
      client: { taskrouter: { v1: { workspaces: () => ws } } } as unknown as Twilio,
      workspaceSid: 'WSdemo',
      now: () => NOW,
    };
    return { deps, d };
  }

  it('reads created and canceled tasks of the period', async () => {
    const { deps, d } = setup();
    const r = await handleRoutingGaps({ Token: 't', days: '7' }, deps);
    d.canceled = new Set(['WT_billing_0']);
    expect(r).toEqual({ status: 200, body: gaps(d, 7, NOW) });
    expect((r.body as GapsResponse).groups[0]).toMatchObject({ tasks: 2, canceled: 1 });
  });

  it('refuses other periods and agents', async () => {
    expect((await handleRoutingGaps({ Token: 't', days: '90' }, setup().deps)).status).toBe(400);
    expect((await handleRoutingGaps({ Token: 't', days: '7' }, setup(['agent']).deps)).status).toBe(
      403,
    );
  });
});
