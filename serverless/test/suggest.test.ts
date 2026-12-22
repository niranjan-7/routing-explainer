import type { ScenarioKey } from '../../scripts/lib/demo-plan';
import type { RoutingData } from '../src/data';
import { handleRoutingSuggest, type HandlerDeps } from '../src/handler';
import { suggest, suggestCandidates } from '../src/suggest';
import type { ErrorBody, SuggestResponse } from '../src/types';
import { whatIf } from '../src/whatif';
import { fakeClient } from './fake-client';
import { dataFor } from './fixtures';

/** Like the fetch layer with `suggestCandidates`: unlisted workers have room for one task. */
function ready(data: RoutingData): RoutingData {
  for (const sid of suggestCandidates(data)) {
    if (!(sid in data.workerChannels))
      data.workerChannels[sid] = { assigned: 0, configured: 1, available: true };
  }
  return data;
}
const fixes = (data: RoutingData) =>
  Object.fromEntries(suggest(ready(data)).fixes.map((f) => [f.workerName, f.change]));
/** The task's only step uses these expressions; `me` is the only worker. */
function one(queue: string, step: string | null, attributes: object, task: object = {}) {
  const d = dataFor('noSkillMatch', { queue: 'billing' });
  const w = d.workers.find((x) => x.friendlyName === 'ben')!;
  d.workers = [{ ...w, friendlyName: 'me', attributes: attributes as typeof w.attributes }];
  d.task.attributes = task as typeof d.task.attributes;
  d.queues = d.queues.map((q) => ({ ...q, targetWorkers: queue }));
  d.workflow.configuration = {
    task_routing: {
      default_filter: { queue: 'TQ_billing', ...(step ? { expression: step } : {}) },
    },
  };
  return fixes(d).me?.attributes;
}

describe('suggest', () => {
  it('fixes each demo scenario', () => {
    expect(fixes(dataFor('noSkillMatch')).ben).toEqual({
      attributes: { skills: ['support', 'billing'] },
    });
    expect(fixes(dataFor('allOffline')).fay).toEqual({ activitySid: 'WA_av' });
    const full = fixes(dataFor('chatCapacityFull'));
    expect(full.eli).toEqual({ activitySid: 'WA_av' });
    expect(full.ann).toEqual({ capacity: 2 });
    const sms = fixes(dataFor('wrongChannel'));
    expect(sms.ann).toEqual({ channelAvailable: true });
    expect(sms.ben).toEqual({ capacity: 1 });
    expect(fixes(dataFor('backlog')).dev).toEqual({ capacity: 2 });
  });

  it.each<ScenarioKey>([
    'noSkillMatch',
    'allOffline',
    'chatCapacityFull',
    'wrongChannel',
    'backlog',
  ])('every fix for %s works when tried on its own', (key) => {
    const data = ready(dataFor(key));
    const { fixes: all } = suggest(data);
    expect(all.length).toBeGreaterThan(0);
    expect(all.length).toBeLessThanOrEqual(5);
    for (const f of all) {
      const { after } = whatIf(data, { workers: { [f.workerSid]: f.change } });
      const row = after.workers.find((w) => w.sid === f.workerSid)!;
      expect(row.cells[after.currentTargetIndex!]!.eligible).toBe(true);
    }
  });

  it('changes as few attributes as possible, and none if something simpler works', () => {
    const count = (key: ScenarioKey) =>
      suggest(ready(dataFor(key))).fixes.map((f) => Object.keys(f.change.attributes ?? {}).length);
    expect(new Set(count('allOffline'))).toEqual(new Set([0]));
    expect(new Set(count('wrongChannel'))).toEqual(new Set([0]));
    expect(new Set(count('noSkillMatch'))).toEqual(new Set([1]));
  });

  it('puts the easiest first and mixes kinds of fixes', () => {
    const data = dataFor('chatCapacityFull');
    const eli = data.workers.find((w) => w.friendlyName === 'eli')!;
    for (let i = 0; i < 30; i++)
      data.workers.push({ ...eli, sid: `WK_x${i}`, friendlyName: `x${i}` });
    const all = suggest(ready(data)).fixes;
    expect(all.map((f) => Object.keys(f.change).join())).toEqual([
      'activitySid',
      'activitySid',
      'activitySid',
      'capacity',
      'capacity',
    ]);
    expect(suggestCandidates(data).length).toBeLessThanOrEqual(22);
  });

  it.each([
    ['skills HAS "a"', null, {}, {}, { skills: ['a'] }],
    ['skills HAS "a" AND skills HAS "b"', null, { skills: ['c'] }, {}, { skills: ['c', 'a', 'b'] }],
    ['skills HAS "a" AND level >= 4', null, { level: 1 }, {}, { skills: ['a'], level: 4 }],
    ['(a == 1 AND b == 1) OR c == 1', null, {}, {}, { c: 1 }],
    ['contact.region == "x"', null, { contact: { team: 1 } }, {}, { 'contact.region': 'x' }],
    ['team IN ["x", "y"]', null, { team: 'z' }, {}, { team: 'x' }],
    ['vip', null, {}, {}, { vip: true }],
    ['5 < level', null, { level: 2 }, {}, { level: 6 }],
    [
      '1 == 1',
      'task.lang IN worker.langs',
      { langs: ['en'] },
      { lang: 'de' },
      { langs: ['en', 'de'] },
    ],
    ['1 == 1', 'worker.level >= task.min', { level: 1 }, { min: '4' }, { level: 4 }],
  ])('%s with %s', (queue, step, worker, task, want) => {
    expect(one(queue, step, worker, task)).toEqual(want);
  });

  it.each([
    ['needs three changes', 'a == 1 AND b == 1 AND c == 1', null, {}],
    ['reads fields TaskRouter sets', 'friendly_name == "someone else"', null, {}],
    ['only the task could fix it', '1 == 1', 'task.x == 1', {}],
    ['contradicts itself', 'a == 1 AND a == 2', null, {}],
    ['cannot be read', 'a ==', null, {}],
  ])('suggests nothing if the rule %s', (_why, queue, step, worker) => {
    expect(one(queue, step, worker)).toBeUndefined();
  });

  it('explains why there is nothing to suggest', () => {
    const note = (d: RoutingData) => {
      const r = suggest(d);
      expect(r.fixes).toEqual([]);
      return r.note;
    };
    expect(note(dataFor('noSkillMatch', { status: 'assigned', queue: null }))).toContain(
      'assigned',
    );
    expect(note(dataFor('noSkillMatch', { ageSeconds: 99999, queue: null }))).toContain(
      'no routing',
    );
    const free = dataFor('chatCapacityFull');
    free.workerChannels.WK_ann = { assigned: 0, configured: 1, available: true };
    expect(note(free)).toContain('already');
    const none = dataFor('noSkillMatch');
    none.workers = [];
    expect(note(none)).toContain('Workflow health');
  });
});

describe('handleRoutingSuggest', () => {
  const taskSid = 'WT' + '0'.repeat(32);
  const deps = (roles: string[]): HandlerDeps => ({
    validateToken: async () => ({ valid: true, roles }),
    client: fakeClient(ready(dataFor('allOffline'))).client,
    workspaceSid: 'WSdemo',
  });
  it('returns fixes and no attribute the rules do not read', async () => {
    const r = await handleRoutingSuggest({ Token: 't', taskSid }, deps(['supervisor']));
    expect(r.status).toBe(200);
    expect((r.body as SuggestResponse).fixes[0]).toEqual({
      workerSid: 'WK_fay',
      workerName: 'fay',
      change: { activitySid: 'WA_av' },
    });
    expect(JSON.stringify(r.body)).not.toContain('example.test');
  });
  it('needs the supervisor or admin role', async () => {
    const r = await handleRoutingSuggest({ Token: 't', taskSid }, deps(['agent']));
    expect(r.status).toBe(403);
    expect((r.body as ErrorBody).error.code).toBe('forbidden');
  });
});
