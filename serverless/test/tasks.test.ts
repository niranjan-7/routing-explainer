import type { Twilio } from 'twilio';
import { handleRoutingTasks, type HandlerDeps } from '../src/handler';
import type { ErrorBody, PendingTasksResponse } from '../src/types';

const task = (n: number) => ({
  sid: `WT${n}`,
  assignmentStatus: 'pending',
  taskChannelUniqueName: 'chat',
  age: n * 10,
  priority: 0,
  taskQueueFriendlyName: n % 2 ? 'General' : undefined,
});

function deps(count: number, over: Partial<HandlerDeps> = {}) {
  const seen: unknown[] = [];
  const client = {
    taskrouter: {
      v1: {
        workspaces: (_sid: string) => ({
          tasks: {
            list: async (o: { limit: number }) => {
              seen.push(o);
              return Array.from({ length: Math.min(count, o.limit) }, (_v, i) => task(i + 1));
            },
          },
        }),
      },
    },
  } as unknown as Twilio;
  const d: HandlerDeps = {
    validateToken: async () => ({ valid: true, roles: ['supervisor'] }),
    client,
    workspaceSid: 'WSdemo',
    now: () => new Date('2026-12-04T11:00:00Z'),
    ...over,
  };
  return { d, seen };
}

describe('handleRoutingTasks', () => {
  it('lists pending and reserved tasks, oldest first, without needing a task SID', async () => {
    const { d, seen } = deps(3);
    const r = await handleRoutingTasks({ Token: 't' }, d);
    expect(r.status).toBe(200);
    const body = r.body as PendingTasksResponse;
    expect(body.tasks).toEqual([
      {
        sid: 'WT1',
        status: 'pending',
        channel: 'chat',
        ageSeconds: 10,
        priority: 0,
        queueName: 'General',
      },
      {
        sid: 'WT2',
        status: 'pending',
        channel: 'chat',
        ageSeconds: 20,
        priority: 0,
        queueName: null,
      },
      {
        sid: 'WT3',
        status: 'pending',
        channel: 'chat',
        ageSeconds: 30,
        priority: 0,
        queueName: 'General',
      },
    ]);
    expect(body.hasMore).toBe(false);
    expect(seen).toEqual([
      { assignmentStatus: ['pending', 'reserved'], ordering: 'DateCreated:asc', limit: 51 },
    ]);
  });

  it('caps the list at 50 and says there is more', async () => {
    const r = await handleRoutingTasks({ Token: 't' }, deps(80).d);
    const body = r.body as PendingTasksResponse;
    expect(body.tasks).toHaveLength(50);
    expect(body.hasMore).toBe(true);
  });

  it('returns an empty list cleanly', async () => {
    const r = await handleRoutingTasks({ Token: 't' }, deps(0).d);
    expect(r.body).toMatchObject({ tasks: [], hasMore: false });
  });

  it('requires a supervisor or admin', async () => {
    const r = await handleRoutingTasks(
      { Token: 't' },
      deps(1, { validateToken: async () => ({ valid: true, roles: ['agent'] }) }).d,
    );
    expect(r.status).toBe(403);
    expect((r.body as ErrorBody).error.code).toBe('forbidden');
  });

  it('rejects a missing token', async () => {
    expect((await handleRoutingTasks({}, deps(1).d)).status).toBe(401);
  });

  it('hides internal errors', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { d } = deps(1);
    d.client = {
      taskrouter: {
        v1: {
          workspaces: () => ({ tasks: { list: async () => Promise.reject(new Error('secret')) } }),
        },
      },
    } as unknown as Twilio;
    const r = await handleRoutingTasks({ Token: 't' }, d);
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('secret');
    spy.mockRestore();
  });
});
