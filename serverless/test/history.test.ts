import type { Twilio } from 'twilio';
import { handleRoutingFinished, handleRoutingHistory, type HandlerDeps } from '../src/handler';
import { buildHistory, readStory, workerAt, type KnownWorker } from '../src/history';
import type { RawEvent } from '../src/timeline';
import type { ErrorBody, FinishedTasksResponse, HistoryResponse } from '../src/types';
import {
  ACCEPTED,
  CANCELED,
  event,
  HISTORY_ACTIVITIES,
  matched,
  OFF,
  offer,
  ON,
  SKILLED,
  T0,
  TASK,
  taskEvent,
  workerData,
} from './history-fixtures';

const at = (ms: number) => new Date(T0 + ms).toISOString();

describe('readStory', () => {
  it('follows offers until one is accepted', () => {
    const s = readStory(TASK, ACCEPTED);
    expect(s.offers.map((o) => [o.workerName, o.result, o.at, o.answeredAt])).toEqual([
      ['ann', 'timeout', at(100), at(30_100)],
      ['ben', 'accepted', at(30_200), at(33_000)],
    ]);
    expect(s.steps).toHaveLength(1); // matched again after the missed offer: it did not move
    expect(s.steps[0]).toMatchObject({ until: at(33_000), reachedBy: 'start', isDefault: false });
    expect(s.decidedMs).toBe(T0 + 30_200);
    expect(s.task).toMatchObject({ outcome: 'completed', reason: 'solved', channel: 'chat' });
  });

  it('records why each step was reached, and the default filter', () => {
    const s = readStory(TASK, CANCELED);
    expect(s.steps.map((x) => [x.queueName, x.reachedBy, x.filterName, x.until])).toEqual([
      ['Support', 'start', 'French', at(60_000)],
      ['Backup', 'timeout', 'French', at(60_100)],
      ['Everyone', 'skipped', null, at(120_000)],
    ]);
    expect(s.steps[2]).toMatchObject({ isDefault: true, filterExpression: null });
    expect(s.decidedStep).toBe(s.steps[2]);
    expect(s.task).toMatchObject({ outcome: 'canceled', reason: 'hangup' });
  });

  it('keeps "accepted" when the reservation is completed or canceled later', () => {
    const s = readStory(TASK, [...ACCEPTED, offer(200_000, 'canceled', 'ben')]);
    expect(s.offers[1]!.result).toBe('accepted');
  });

  it('prefers completed or canceled over a later delete', () => {
    const s = readStory(TASK, [...CANCELED, taskEvent(130_000, 'task.deleted')]);
    expect(s.task).toMatchObject({ outcome: 'canceled', endedAt: at(120_000) });
  });

  it('knows unfinished tasks and missing records', () => {
    expect(readStory(TASK, ACCEPTED.slice(0, -1)).task.outcome).toBe('assigned');
    expect(readStory(TASK, ACCEPTED.slice(0, 3)).task.outcome).toBe('waiting');
    expect(() => readStory(TASK, [])).toThrow(/no record of this task/);
  });

  it('survives events without data', () => {
    const bare = [
      event(0, 'task.created', {}),
      { ...event(5, 'task.canceled', {}), eventData: null },
    ];
    expect(readStory(TASK, bare)).toMatchObject({ steps: [], offers: [], decidedStep: null });
  });
});

describe('workerAt', () => {
  const now: KnownWorker = {
    sid: 'WK_w',
    friendlyName: 'w',
    attributes: { v: 'now' },
    activitySid: OFF,
    deleted: false,
  };
  const data = (v: string, activity = ON, previous?: string) => ({
    ...workerData('w', { v }, activity),
    ...(previous ? { worker_previous_activity_sid: previous } : {}),
  });
  const activity = (ms: number, v: string, to: string, from: string) =>
    event(ms, 'worker.activity.update', data(v, to, from));
  const edit = (ms: number, v: string) => event(ms, 'worker.attributes.update', data(v));
  const run = (before: RawEvent[], after: RawEvent[], complete = true) => {
    const e = { before, after, activityComplete: complete, editsComplete: complete };
    const w = workerAt(now, e, T0);
    return [w.activitySid, w.activityEvidence, w.attributes.v, w.attributesEvidence];
  };

  it('is unchanged if nothing happened since', () =>
    expect(run([], [])).toEqual([OFF, 'unchanged', 'now', 'unchanged']));
  it('takes the previous activity from the first change after', () =>
    expect(run([], [activity(50_000, 'x', OFF, 'WA_2'), activity(9000, 'x', 'WA_2', ON)])).toEqual([
      ON,
      'recorded',
      'now',
      'unchanged',
    ]));
  it('takes attributes from an event before the first edit', () =>
    expect(run([], [activity(5000, 'old', OFF, ON), edit(60_000, 'now')])[2]).toBe('old'));
  it('does not trust an event of the same update: it already shows the new attributes', () => {
    const after = [activity(5000, 'new', OFF, ON), edit(5009, 'new')];
    expect(run([], after)).toEqual([ON, 'recorded', 'now', 'guess']);
    expect(run([edit(-9000, 'old')], after)).toEqual([ON, 'recorded', 'old', 'recorded']);
  });
  it('uses the last event before if the later ones may have gaps', () => {
    expect(run([], [], false)).toEqual([OFF, 'guess', 'now', 'guess']);
    expect(run([edit(-9000, 'older'), edit(-10, 'old')], [], false)).toEqual([
      ON,
      'recorded',
      'old',
      'recorded',
    ]);
  });
  it('ignores other workers', () => {
    const other = event(10, 'worker.activity.update', workerData('x', {}));
    expect(run([], [other])[1]).toBe('unchanged');
  });
});

describe('buildHistory', () => {
  const past = (name: string, over = {}) => ({
    sid: `WK_${name}`,
    friendlyName: name,
    attributes: SKILLED as KnownWorker['attributes'],
    activitySid: ON,
    activityName: 'Available',
    available: true,
    deleted: false,
    activityEvidence: 'recorded' as const,
    attributesEvidence: 'recorded' as const,
    ...over,
  });
  const people = [
    past('zoe', { attributes: { skills: ['support'], langs: ['en'] } }),
    past('cat', { available: false, activityName: 'Offline' }),
    past('ben'),
    past('dan'),
    past('ann'),
  ];

  it('judges every worker by the rules and attributes of that moment', () => {
    const h = buildHistory(readStory(TASK, ACCEPTED), people);
    expect(h.workers.map((w) => [w.friendlyName, w.verdict])).toEqual([
      ['ann', 'offered'],
      ['ben', 'offered'],
      ['dan', 'could'],
      ['cat', 'unavailable'],
      ['zoe', 'no_match'],
    ]);
    expect(h.workers[4]!.failingClauses.join()).toContain('worker.langs = ["en"]');
    expect(h.summary).toMatch(/^ben accepted this task after 33 seconds, through filter "French"/);
    expect(h.summary).toContain('1 other offer was not accepted.');
    expect(h.summary).toContain(
      '1 other worker also matched and was available, but may have had no room',
    );
  });

  it('never claims certainty that rests on a guess', () => {
    const sure = buildHistory(readStory(TASK, ACCEPTED), [past('ben')]);
    expect(sure.summary).toContain('Nobody else matched');
    expect(sure.notes.join()).not.toContain('guess');
    const guess = [past('ben'), { ...people[0]!, attributesEvidence: 'guess' as const }];
    const unsure = buildHistory(readStory(TASK, ACCEPTED), guess);
    expect(unsure.summary).toContain('Probably nobody else matched');
    expect(unsure.notes.join()).toContain('guess');
  });

  it('explains a task nobody took', () => {
    const none = buildHistory(readStory(TASK, CANCELED), [past('x', { attributes: {} })]).summary;
    expect(none).toMatch(
      /^This task was canceled after 2 minutes without being accepted \(hangup\)/,
    );
    expect(none).toContain('step 3: the default filter and queue Everyone');
    expect(none).toContain('nobody matched and was available');
    const busy = buildHistory(readStory(TASK, CANCELED), [past('x')]).summary;
    expect(busy).toContain('1 worker matched and was available, but probably had no room');
  });

  it('says when the beginning is missing', () => {
    const h = buildHistory(
      readStory(
        TASK,
        ACCEPTED.filter((e) => e.eventType !== 'task.created'),
      ),
      [],
    );
    expect(h.notes[0]).toContain('beginning is missing');
  });

  it('returns only attributes the rules read', () => {
    const h = buildHistory(readStory(TASK, ACCEPTED), people);
    expect(h.task.attributes).toEqual({ lang: 'fr' });
    expect(h.offers[0]!.attributes).toEqual({ skills: ['support'], langs: ['fr'] });
    expect(JSON.stringify(h)).not.toContain('secret');
  });
});

describe('Functions', () => {
  const NOW = new Date(T0 + 86_400_000);
  interface Query {
    taskSid?: string;
    workerSid?: string;
    eventType?: string;
    startDate: Date;
    endDate?: Date;
    limit: number;
  }
  const living = (name: string, attributes: unknown, activitySid: string, created = -9e9) => ({
    sid: `WK_${name}`,
    friendlyName: name,
    attributes: JSON.stringify(attributes),
    activitySid,
    dateCreated: new Date(T0 + created),
  });
  function setup(events: RawEvent[], workers: ReturnType<typeof living>[], roles = ['admin']) {
    const queries: Query[] = [];
    const data = (e: RawEvent) => e.eventData as Record<string, string>;
    const ws = {
      activities: { list: async () => HISTORY_ACTIVITIES },
      workers: { list: async () => workers },
      events: {
        list: async (q: Query) => {
          queries.push(q);
          return events
            .filter(
              (e) =>
                (!q.taskSid || data(e).task_sid === q.taskSid) &&
                (!q.workerSid || data(e).worker_sid === q.workerSid) &&
                (!q.eventType || e.eventType === q.eventType) &&
                e.eventDateMs! >= q.startDate.getTime() &&
                (!q.endDate || e.eventDateMs! <= q.endDate.getTime()),
            )
            .slice(0, q.limit);
        },
      },
    };
    const deps: HandlerDeps = {
      validateToken: async () => ({ valid: true, roles }),
      client: { taskrouter: { v1: { workspaces: () => ws } } } as unknown as Twilio,
      workspaceSid: 'WSdemo',
      now: () => NOW,
    };
    return { deps, queries };
  }
  const history = async (events: RawEvent[], workers: ReturnType<typeof living>[]) => {
    const s = setup(events, workers);
    const r = await handleRoutingHistory({ Token: 't', taskSid: TASK }, s.deps);
    expect(r.status).toBe(200);
    return { h: r.body as HistoryResponse, queries: s.queries };
  };

  it('rebuilds changed, deleted and new workers with a fixed number of requests', async () => {
    const events = [
      ...ACCEPTED,
      // dan was available then and went offline later; eve was deleted; new came later.
      event(90_000, 'worker.activity.update', {
        ...workerData('dan', SKILLED, OFF),
        worker_previous_activity_sid: ON,
      }),
      event(95_000, 'worker.deleted', workerData('eve', SKILLED, OFF)),
      event(94_000, 'worker.activity.update', {
        ...workerData('eve', SKILLED, OFF),
        worker_previous_activity_sid: ON,
      }),
      event(96_000, 'worker.created', workerData('tmp', SKILLED)),
      event(97_000, 'worker.deleted', workerData('tmp', SKILLED)),
    ];
    const many = Array.from({ length: 40 }, (_x, i) => living(`w${i}`, {}, OFF));
    const { h, queries } = await history(events, [
      living('ann', {}, OFF), // changed since; the offer recorded what counted
      living('ben', SKILLED, ON),
      living('dan', SKILLED, OFF),
      living('new', SKILLED, ON, 99_000),
      ...many,
    ]);
    const byName = new Map(h.workers.map((w) => [w.friendlyName, w]));
    expect(byName.get('ann')).toMatchObject({ verdict: 'offered', attributesEvidence: 'recorded' });
    expect(byName.get('dan')).toMatchObject({ verdict: 'could', activityName: 'Available' });
    expect(byName.get('eve')).toMatchObject({ verdict: 'could', deleted: true });
    expect(byName.has('new')).toBe(false);
    expect(byName.has('tmp')).toBe(false);
    expect(byName.get('w0')).toMatchObject({ activityEvidence: 'unchanged' });
    expect(queries).toHaveLength(7);
  });

  it('looks further back for one worker only when the wide search is not enough', async () => {
    const edit = (ms: number, a: unknown) =>
      event(ms, 'worker.attributes.update', workerData('dan', a));
    const old = [edit(-3 * 86_400_000, SKILLED), ...ACCEPTED, edit(90_000, {})];
    const { h, queries } = await history(old, [living('ben', SKILLED, ON), living('dan', {}, ON)]);
    expect(queries.filter((q) => q.workerSid)).toHaveLength(1);
    expect(h.workers.find((w) => w.friendlyName === 'dan')).toMatchObject({
      verdict: 'could',
      attributesEvidence: 'recorded',
    });
  });

  it('lists an offered worker even if every other trace is gone', async () => {
    const { h } = await history(ACCEPTED, []);
    expect(h.workers.map((w) => [w.friendlyName, w.deleted])).toEqual([
      ['ann', true],
      ['ben', true],
    ]);
  });

  it('says plainly when there is no record', async () => {
    const r = await handleRoutingHistory({ Token: 't', taskSid: TASK }, setup([], []).deps);
    expect(r.status).toBe(422);
    expect((r.body as ErrorBody).error).toMatchObject({ code: 'task_not_found' });
  });

  it('lists finished tasks newest first, each once, looking back only as far as needed', async () => {
    const many = Array.from({ length: 60 }, (_x, i) =>
      taskEvent(80_000_000 + i * 1000, 'task.completed', { task_sid: `WT_${i}` }),
    );
    const near = setup([...many, matched(0)], []);
    const r = await handleRoutingFinished({ Token: 't' }, near.deps);
    const { tasks } = r.body as FinishedTasksResponse;
    expect(tasks).toHaveLength(50);
    expect(tasks[0]!.sid).toBe('WT_59');
    expect(near.queries).toHaveLength(6); // one hour, then one day

    const few = setup([...CANCELED, taskEvent(130_000, 'task.deleted')], []);
    const body = (await handleRoutingFinished({ Token: 't' }, few.deps)).body;
    expect((body as FinishedTasksResponse).tasks).toEqual([
      {
        sid: TASK,
        endedAt: at(120_000),
        outcome: 'canceled',
        reason: 'hangup',
        channel: 'chat',
        queueName: null,
        workflowName: 'Main',
      },
    ]);
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it('need the supervisor or admin role', async () => {
    const { deps } = setup([], [], ['agent']);
    expect((await handleRoutingFinished({ Token: 't' }, deps)).status).toBe(403);
    expect((await handleRoutingHistory({ Token: 't', taskSid: TASK }, deps)).status).toBe(403);
  });
});
