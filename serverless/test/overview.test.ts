import type { Twilio } from 'twilio';
import type { ScenarioKey } from '../../scripts/lib/demo-plan';
import type { OverviewData } from '../src/data';
import { OVERVIEW_LOOKUPS } from '../src/fetch';
import { handleRoutingOverview, type HandlerDeps } from '../src/handler';
import { overview, overviewCandidates } from '../src/overview';
import { buildReport } from '../src/report';
import type { ErrorBody, OverviewResponse } from '../src/types';
import { dataFor } from './fixtures';
import { demoOverview } from './overview-fixtures';

const NOW = new Date('2026-12-04T11:00:00Z');

const causes = (d: OverviewData) =>
  Object.fromEntries(overview(d, NOW).tasks.map((t) => [t.sid.replace('WT_', ''), t.cause]));

describe('overview', () => {
  it('finds the right cause for all five demo tasks', () => {
    expect(causes(demoOverview())).toEqual({
      noSkillMatch: 'no_match',
      allOffline: 'nobody_available',
      chatCapacityFull: 'at_capacity',
      wrongChannel: 'at_capacity', // ben has room 0 for sms; ann does not accept it at all
      backlog: 'at_capacity',
    });
  });

  it('says the same as the single-task report', () => {
    for (const t of overview(demoOverview(['noSkillMatch', 'allOffline']), NOW).tasks) {
      const r = buildReport(dataFor(t.sid.replace('WT_', '') as ScenarioKey), NOW);
      expect(t.step).toBe(r.currentTargetIndex! + 1);
      expect(t.queueName).toBe(r.targetTrace[r.currentTargetIndex!]!.queueName);
      expect(t.summary).toBe(r.verdict.summary);
    }
  });

  it('separates the other causes', () => {
    const one = (change: (d: OverviewData) => void) => {
      const d = demoOverview(['chatCapacityFull']);
      change(d);
      return overview(d, NOW).tasks[0]!;
    };
    const setAll = (d: OverviewData, chat: { configured: number; available: boolean }) => {
      for (const sid of Object.keys(d.channels))
        d.channels[sid] = { chat: { assigned: 0, ...chat } };
    };
    expect(one((d) => setAll(d, { configured: 1, available: true })).cause).toBe('can_route');
    expect(one((d) => setAll(d, { configured: 1, available: false })).cause).toBe('channel_off');
    expect(one((d) => (d.tasks[0]!.assignmentStatus = 'reserved')).cause).toBe('being_offered');
    expect(one((d) => (d.channels = {}))).toMatchObject({
      cause: 'not_checked',
      summary: expect.stringContaining('Too many workers'),
    });
  });

  it('keeps going when one workflow is missing or broken', () => {
    const d = demoOverview();
    d.tasks[0]!.workflowSid = 'WW_gone';
    d.tasks[1]!.workflowSid = 'WW_bad';
    d.workflows.WW_bad = { friendlyName: 'Bad', configuration: '{oops' };
    const { tasks } = overview(d, NOW);
    expect(tasks.map((t) => t.cause)).toEqual([
      'no_step',
      'no_step',
      'at_capacity',
      'at_capacity',
      'at_capacity',
    ]);
    expect(tasks[1]).toMatchObject({ workflowName: 'Bad', step: null });
    expect(overviewCandidates(d).length).toBeGreaterThan(0);
  });

  it('returns no attributes', () => {
    expect(JSON.stringify(overview(demoOverview(), NOW))).not.toContain('example.test');
  });

  it('handles 200 tasks and 500 workers within the time a Function has', () => {
    const d = demoOverview();
    const base = d.workers.find((w) => w.friendlyName === 'ben')!;
    for (let i = 0; i < 500; i++)
      d.workers.push({ ...base, sid: `WK_x${i}`, friendlyName: `w${i}` });
    d.tasks = Array.from({ length: 200 }, (_x, i) => ({ ...d.tasks[i % 5]!, sid: `WT_${i}` }));
    const t0 = Date.now();
    expect(overviewCandidates(d).length).toBeGreaterThan(OVERVIEW_LOOKUPS);
    expect(overview(d, NOW).tasks).toHaveLength(200);
    const ms = Date.now() - t0;
    if (process.env.TIMING) console.log('overview ms', ms);
    expect(ms).toBeLessThan(5000);
  });
});

describe('handleRoutingOverview', () => {
  function setup(d: OverviewData, roles = ['supervisor']) {
    const lookups: string[] = [];
    const listed: unknown[] = [];
    const ws = {
      taskQueues: { list: async () => d.queues },
      activities: { list: async () => d.activities },
      workflows: {
        list: async () => Object.entries(d.workflows).map(([sid, w]) => ({ sid, ...w })),
      },
      tasks: {
        list: async (o: { limit: number }) => {
          listed.push(o);
          return d.tasks.slice(0, o.limit).map((t) => ({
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
            list: async () => {
              lookups.push(sid);
              return Object.entries(d.channels[sid] ?? {}).map(([name, c]) => ({
                taskChannelUniqueName: name,
                assignedTasks: c.assigned,
                configuredCapacity: c.configured,
                available: c.available,
              }));
            },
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
    return { deps, lookups, listed };
  }

  it('explains every waiting task, looking up each worker only once', async () => {
    const d = demoOverview();
    const { deps, lookups, listed } = setup(d);
    const r = await handleRoutingOverview({ Token: 't' }, deps);
    expect(r).toEqual({ status: 200, body: overview(d, NOW) });
    expect(lookups.length).toBe(new Set(lookups).size);
    expect(listed).toEqual([
      {
        assignmentStatus: ['pending', 'reserved'],
        ordering: 'DateCreated:asc',
        limit: 201,
        pageSize: 100,
      },
    ]);
  });

  it('caps the tasks and the lookups on a large workspace', async () => {
    const d = demoOverview(['chatCapacityFull']);
    const base = d.workers.find((w) => w.friendlyName === 'ben')!;
    for (let i = 0; i < 400; i++)
      d.workers.push({ ...base, sid: `WK_x${i}`, friendlyName: `w${i}` });
    d.tasks = Array.from({ length: 250 }, (_x, i) => ({ ...d.tasks[0]!, sid: `WT_${i}` }));
    const { deps, lookups } = setup(d);
    const body = (await handleRoutingOverview({ Token: 't' }, deps)).body as OverviewResponse;
    expect(body.hasMore).toBe(true);
    expect(body.tasks).toHaveLength(200);
    expect(lookups).toHaveLength(OVERVIEW_LOOKUPS);
    expect(body.tasks[0]!.cause).toBe('not_checked');
  });

  it('needs the supervisor or admin role', async () => {
    const { deps } = setup(demoOverview(), ['agent']);
    const r = await handleRoutingOverview({ Token: 't' }, deps);
    expect(r.status).toBe(403);
    expect((r.body as ErrorBody).error.code).toBe('forbidden');
  });
});
