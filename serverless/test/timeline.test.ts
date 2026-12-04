import type { Twilio } from 'twilio';
import { handleRoutingTimeline, type HandlerDeps } from '../src/handler';
import { buildTimeline } from '../src/timeline';
import type { TimelineResponse } from '../src/types';

const SID = 'WT' + 'a'.repeat(32);
const NOW = new Date('2026-12-04T11:00:00Z');
const ev = (eventType: string, eventDate: string, eventData: unknown = {}) => ({
  eventType,
  eventDate: new Date(eventDate),
  description: `desc ${eventType}`,
  resourceSid: SID,
  eventData,
});

function deps(events: ReturnType<typeof ev>[], over: Partial<HandlerDeps> = {}) {
  const seen: Record<string, unknown>[] = [];
  const client = {
    taskrouter: {
      v1: {
        workspaces: () =>
          Object.assign(
            (sid: string) => ({
              fetch: async () => {
                if (sid === 'WK_gone') throw new Error('404');
                return { friendlyName: `name_${sid}` };
              },
            }),
            {
              events: {
                list: async (o: Record<string, unknown>) => {
                  seen.push(o);
                  return events;
                },
              },
              taskQueues: { list: async () => [{ sid: 'TQ1', friendlyName: 'General' }] },
            },
          ),
      },
    },
  } as unknown as Twilio;
  const d: HandlerDeps = {
    validateToken: async () => ({ valid: true, roles: ['supervisor'] }),
    client,
    workspaceSid: 'WSdemo',
    now: () => NOW,
    ...over,
  };
  return { d, seen };
}

describe('buildTimeline', () => {
  it('sorts by time (the docs do not state an order) and words each event', () => {
    const out = buildTimeline(
      [
        ev('reservation.rejected', '2026-12-04T10:03:00Z', { worker_sid: 'WK1' }),
        ev('task-queue.entered', '2026-12-04T10:01:00Z', { task_queue_sid: 'TQ1' }),
        ev('task.created', '2026-12-04T10:00:00Z'),
      ],
      { queues: { TQ1: 'General' }, workers: { WK1: 'ann' } },
    );
    expect(out.map((e) => e.label)).toEqual([
      'Task created',
      'Entered queue General',
      'Rejected by ann',
    ]);
    expect(out[2]).toMatchObject({ tone: 'bad', workerName: 'ann' });
  });

  it('copes with unknown event types and missing event_data keys', () => {
    const out = buildTimeline(
      [
        ev('something.new', '2026-12-04T10:00:00Z'),
        ev('task-queue.entered', '2026-12-04T10:01:00Z', null),
      ],
      { queues: {}, workers: {} },
    );
    expect(out[0]!.label).toBe('desc something.new');
    expect(out[1]!.label).toBe('Entered queue');
  });

  it('drops events with an unreadable date', () => {
    expect(buildTimeline([ev('task.created', 'nope')], { queues: {}, workers: {} })).toEqual([]);
  });
});

describe('handleRoutingTimeline', () => {
  it('asks for this task only, within retention, and names queues and workers', async () => {
    const { d, seen } = deps([
      ev('reservation.timeout', '2026-12-04T10:05:00Z', { worker_sid: 'WK_gone' }),
      ev('task-queue.entered', '2026-12-04T10:00:00Z', { task_queue_sid: 'TQ1' }),
    ]);
    const r = await handleRoutingTimeline({ Token: 't', taskSid: SID }, d);
    expect(r.status).toBe(200);
    const body = r.body as TimelineResponse;
    expect(body.events.map((e) => e.label)).toEqual([
      'Entered queue General',
      'Reservation timed out',
    ]);
    expect(body.note).toBeNull();
    expect(seen[0]).toMatchObject({ taskSid: SID });
    const start = seen[0]!.startDate as Date;
    expect(NOW.getTime() - start.getTime()).toBeLessThan(30 * 86_400_000);
  });

  it('explains an empty result and a capped one', async () => {
    const empty = await handleRoutingTimeline({ Token: 't', taskSid: SID }, deps([]).d);
    expect((empty.body as TimelineResponse).note).toMatch(/30 days/);
    const many = Array.from({ length: 501 }, (_v, i) =>
      ev('task.updated', `2026-12-04T10:00:${String(i % 60).padStart(2, '0')}Z`),
    );
    const capped = await handleRoutingTimeline({ Token: 't', taskSid: SID }, deps(many).d);
    expect((capped.body as TimelineResponse).events).toHaveLength(500);
    expect((capped.body as TimelineResponse).note).toMatch(/first 500/);
  });

  it('enforces auth like the other Functions', async () => {
    expect((await handleRoutingTimeline({ taskSid: SID }, deps([]).d)).status).toBe(401);
    const agent = deps([], { validateToken: async () => ({ valid: true, roles: ['agent'] }) }).d;
    expect((await handleRoutingTimeline({ Token: 't', taskSid: SID }, agent)).status).toBe(403);
    expect((await handleRoutingTimeline({ Token: 't', taskSid: 'x' }, deps([]).d)).status).toBe(
      400,
    );
  });

  it('maps rate limiting and other failures', async () => {
    const boom = (status?: number) =>
      deps([], {
        client: {
          taskrouter: {
            v1: {
              workspaces: () => ({
                events: {
                  list: async () => {
                    throw Object.assign(new Error('x'), { status });
                  },
                },
              }),
            },
          },
        } as unknown as Twilio,
      }).d;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await handleRoutingTimeline({ Token: 't', taskSid: SID }, boom(429))).status).toBe(503);
    expect((await handleRoutingTimeline({ Token: 't', taskSid: SID }, boom())).status).toBe(500);
  });
});
