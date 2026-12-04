import type { Twilio } from 'twilio';
import type { RoutingData } from '../src/data';
import { fetchRoutingData, mapLimit } from '../src/fetch';
import { handleRoutingReport, type HandlerDeps } from '../src/handler';
import { buildReport } from '../src/report';
import type { ErrorBody, RoutingReport } from '../src/types';
import { dataFor } from './fixtures';

/** A fake of the slice of the twilio@5 SDK that fetchRoutingData uses. */
function fakeClient(data: RoutingData, opts: { failTaskFetch?: unknown; delayMs?: number } = {}) {
  const stats = { channelLookups: 0, inFlight: 0, maxInFlight: 0, workerFetches: 0 };
  const fullWorker = (sid: string) => {
    const w = data.workers.find((x) => x.sid === sid)!;
    return { ...w, attributes: JSON.stringify(w.attributes) };
  };
  const ws = {
    tasks: Object.assign(
      (_sid: string) => ({
        fetch: async () => {
          if (opts.failTaskFetch) throw opts.failTaskFetch;
          const t = data.task;
          return {
            sid: t.sid,
            attributes: JSON.stringify(t.attributes),
            assignmentStatus: t.assignmentStatus,
            taskChannelUniqueName: t.channel,
            age: t.ageSeconds,
            priority: t.priority,
            dateCreated: new Date(t.dateCreated),
            taskQueueSid: t.queueSid ?? undefined,
            taskQueueFriendlyName: t.queueName ?? undefined,
            workflowSid: data.workflow.sid,
          };
        },
      }),
      {
        list: async () =>
          data.pendingTasks.map((p) => ({ ...p, dateCreated: new Date(p.dateCreated) })),
      },
    ),
    workflows: (_sid: string) => ({
      fetch: async () => ({
        sid: data.workflow.sid,
        friendlyName: data.workflow.friendlyName,
        configuration: JSON.stringify(data.workflow.configuration),
      }),
    }),
    taskQueues: { list: async () => data.queues },
    activities: { list: async () => data.activities },
    workers: Object.assign(
      (sid: string) => ({
        fetch: async () => {
          stats.workerFetches++;
          return fullWorker(sid);
        },
        workerChannels: (_name: string) => ({
          fetch: async () => {
            stats.channelLookups++;
            stats.inFlight++;
            stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
            await new Promise((r) => setTimeout(r, opts.delayMs ?? 0));
            stats.inFlight--;
            const c = data.workerChannels[sid];
            if (!c) throw Object.assign(new Error('not found'), { status: 404 });
            return {
              assignedTasks: c.assigned,
              configuredCapacity: c.configured,
              available: c.available,
            };
          },
        }),
      }),
      {
        // `ann` comes back WITHOUT attributes, as the docs say list responses may.
        list: async () =>
          data.workers.map((w) => ({
            ...w,
            attributes: w.friendlyName === 'ann' ? undefined : JSON.stringify(w.attributes),
          })),
      },
    ),
  };
  const client = { taskrouter: { v1: { workspaces: (_sid: string) => ws } } } as unknown as Twilio;
  return { client, stats };
}

const FIXED = new Date('2026-12-04T11:00:00Z');
const SIDS = {
  chatCapacityFull: 'WT0123456789abcdef0123456789abcdef',
};

describe('mapLimit', () => {
  it('never exceeds the limit and preserves order', async () => {
    let inFlight = 0;
    let max = 0;
    const out = await mapLimit([...Array(40).keys()], 10, async (n) => {
      inFlight++;
      max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      return n * 2;
    });
    expect(max).toBeLessThanOrEqual(10);
    expect(max).toBeGreaterThan(1);
    expect(out).toEqual([...Array(40).keys()].map((n) => n * 2));
  });

  it('handles an empty list', async () => {
    expect(await mapLimit([], 10, async (n) => n)).toEqual([]);
  });
});

describe('fetchRoutingData', () => {
  it.each(['noSkillMatch', 'allOffline', 'chatCapacityFull', 'wrongChannel', 'backlog'] as const)(
    'reads %s through the SDK shape and produces the same report as the fixture',
    async (key) => {
      const expected = dataFor(key);
      const { client } = fakeClient(expected);
      const fetched = await fetchRoutingData(client, 'WSdemo', expected.task.sid);
      expect(buildReport(fetched, FIXED)).toEqual(buildReport(expected, FIXED));
    },
  );

  it('falls back to a single fetch for workers whose list entry lacks attributes', async () => {
    const data = dataFor('chatCapacityFull');
    const { client, stats } = fakeClient(data);
    const fetched = await fetchRoutingData(client, 'WSdemo', data.task.sid);
    expect(stats.workerFetches).toBe(1);
    expect(fetched.workers.find((w) => w.friendlyName === 'ann')?.attributes).toMatchObject({
      skills: ['support', 'sales'],
    });
  });

  it('looks up channels only for candidates, never more than 10 at once', async () => {
    const small = fakeClient(dataFor('noSkillMatch'));
    await fetchRoutingData(small.client, 'WSdemo', 'WT1');
    expect(small.stats.channelLookups).toBe(0);

    const data = dataFor('chatCapacityFull');
    const base = data.workers.find((w) => w.friendlyName === 'ben')!;
    for (let i = 0; i < 40; i++) {
      data.workers.push({ ...base, sid: `WK_x${i}`, friendlyName: `w${i}` });
      data.workerChannels[`WK_x${i}`] = { assigned: 0, configured: 1, available: true };
    }
    const big = fakeClient(data, { delayMs: 3 });
    const fetched = await fetchRoutingData(big.client, 'WSdemo', data.task.sid);
    expect(big.stats.channelLookups).toBe(42);
    expect(big.stats.maxInFlight).toBeLessThanOrEqual(10);
    expect(buildReport(fetched, FIXED).verdict.eligibleWorkers).toBe(40);
  });

  it('turns a missing worker channel (404) into an unavailable channel', async () => {
    const data = dataFor('chatCapacityFull');
    const { client } = fakeClient({
      ...data,
      workerChannels: { ...data.workerChannels, WK_ben: null },
    });
    const fetched = await fetchRoutingData(client, 'WSdemo', data.task.sid);
    expect(fetched.workerChannels['WK_ben']).toBeNull();
  });

  it('reports an unknown task in plain English', async () => {
    const { client } = fakeClient(dataFor('noSkillMatch'), {
      failTaskFetch: Object.assign(new Error('nope'), { status: 404 }),
    });
    await expect(fetchRoutingData(client, 'WSdemo', 'WT1')).rejects.toThrow(/was not found/);
  });
});

describe('handleRoutingReport', () => {
  const taskSid = SIDS.chatCapacityFull;
  const make = (over: Partial<HandlerDeps> = {}, clientOpts = {}): HandlerDeps => ({
    validateToken: async () => ({ valid: true, roles: ['supervisor'] }),
    client: fakeClient(dataFor('chatCapacityFull'), clientOpts).client,
    workspaceSid: 'WSdemo',
    now: () => FIXED,
    ...over,
  });
  const errorOf = (r: { body: unknown }) => (r.body as ErrorBody).error;

  it('returns the report for a supervisor', async () => {
    const r = await handleRoutingReport({ Token: 't', taskSid }, make());
    expect(r.status).toBe(200);
    expect((r.body as RoutingReport).verdict.summary).toContain('2 are at chat capacity');
    expect((r.body as RoutingReport).generatedAt).toBe(FIXED.toISOString());
  });

  it('allows admins', async () => {
    const r = await handleRoutingReport(
      { Token: 't', taskSid },
      make({ validateToken: async () => ({ valid: true, roles: ['admin'] }) }),
    );
    expect(r.status).toBe(200);
  });

  it('rejects a missing token with 401', async () => {
    const r = await handleRoutingReport({ taskSid }, make());
    expect(r.status).toBe(401);
    expect(errorOf(r).code).toBe('missing_token');
  });

  it.each([
    ['validator throws', async () => Promise.reject(new Error('bad jwe'))],
    ['valid=false', async () => ({ valid: false, roles: ['supervisor'] })],
  ])('rejects an invalid token (%s) with 403', async (_n, validateToken) => {
    const r = await handleRoutingReport({ Token: 't', taskSid }, make({ validateToken }));
    expect(r.status).toBe(403);
    expect(errorOf(r).code).toBe('invalid_token');
  });

  it.each([[['agent']], [[]], [undefined]])('rejects roles %j with 403', async (roles) => {
    const r = await handleRoutingReport(
      { Token: 't', taskSid },
      make({ validateToken: async () => ({ valid: true, roles }) }),
    );
    expect(r.status).toBe(403);
    expect(errorOf(r).code).toBe('forbidden');
    expect(errorOf(r).message).toMatch(/supervisors and admins/);
  });

  it('checks the role before touching TaskRouter', async () => {
    const client = fakeClient(dataFor('chatCapacityFull'), {
      failTaskFetch: new Error('must not be called'),
    });
    const r = await handleRoutingReport(
      { Token: 't', taskSid },
      make({
        client: client.client,
        validateToken: async () => ({ valid: true, roles: ['agent'] }),
      }),
    );
    expect(r.status).toBe(403);
  });

  it.each([undefined, '', 'nope', 'WT123', 'WK0123456789abcdef0123456789abcdef'])(
    'rejects task SID %j with 400',
    async (sid) => {
      const r = await handleRoutingReport({ Token: 't', taskSid: sid }, make());
      expect(r.status).toBe(400);
      expect(errorOf(r).code).toBe('bad_task_sid');
    },
  );

  it('maps an unknown task to 422 with a plain-English message', async () => {
    const r = await handleRoutingReport(
      { Token: 't', taskSid },
      make({}, { failTaskFetch: Object.assign(new Error('x'), { status: 404 }) }),
    );
    expect(r.status).toBe(422);
    expect(errorOf(r).message).toMatch(/was not found in this workspace/);
  });

  it('maps rate limiting to 503', async () => {
    const r = await handleRoutingReport(
      { Token: 't', taskSid },
      make({}, { failTaskFetch: Object.assign(new Error('x'), { status: 429 }) }),
    );
    expect(r.status).toBe(503);
    expect(errorOf(r).code).toBe('rate_limited');
  });

  it('hides internal errors behind a generic message', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await handleRoutingReport(
      { Token: 'secret-token', taskSid },
      make({}, { failTaskFetch: new Error('db password is hunter2') }),
    );
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('hunter2');
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret-token');
    spy.mockRestore();
  });
});
