import { handleRoutingWhatIf, type HandlerDeps } from '../src/handler';
import type { ErrorBody, WhatIfChanges, WhatIfResponse } from '../src/types';
import { BadChanges, parseChanges } from '../src/whatif';
import type { ScenarioKey } from '../../scripts/lib/demo-plan';
import { fakeClient } from './fake-client';
import { dataFor, workerSid } from './fixtures';

const FIXED = new Date('2026-12-04T11:00:00Z');
const deps = (key: ScenarioKey, over: Partial<HandlerDeps> = {}) => {
  const { client, stats } = fakeClient(
    { ...dataFor(key), workerChannels: channels(key) },
    { delayMs: 0 },
  );
  const d: HandlerDeps = {
    validateToken: async () => ({ valid: true, roles: ['supervisor'] }),
    client,
    workspaceSid: 'WSdemo',
    now: () => FIXED,
    ...over,
  };
  return { d, stats };
};
/** Everyone has a real capacity of 1 with nothing assigned unless the fixture says otherwise. */
const channels = (key: ScenarioKey) => ({
  ...Object.fromEntries(
    dataFor(key).workers.map((w) => [w.sid, { assigned: 0, configured: 1, available: true }]),
  ),
  ...dataFor(key).workerChannels,
});
const taskSid = 'WT' + '0'.repeat(32);
const ask = async (key: ScenarioKey, changes: WhatIfChanges) => {
  const { d } = deps(key);
  const r = await handleRoutingWhatIf({ Token: 't', taskSid, changes: JSON.stringify(changes) }, d);
  expect(r.status).toBe(200);
  return r.body as WhatIfResponse;
};
const eligible = (r: WhatIfResponse['after']) =>
  r.workers
    .filter((w) => r.currentTargetIndex !== null && w.cells[r.currentTargetIndex]?.eligible)
    .map((w) => w.friendlyName);

describe('what if', () => {
  it('a worker gets the missing skill', async () => {
    const r = await ask('noSkillMatch', {
      workers: { [workerSid('ben')]: { attributes: { skills: ['support', 'billing'] } } },
    });
    expect(eligible(r.before)).toEqual([]);
    expect(eligible(r.after)).toEqual(['ben']); // a new candidate: capacity was looked up
    expect(r.after.verdict.summary).toMatch(/^1 worker can take this task/);
  });

  it('a worker becomes available', async () => {
    const r = await ask('allOffline', {
      workers: { [workerSid('fay')]: { activitySid: 'WA_av' } },
    });
    // The French step is no longer skipped: skip_if counts available workers.
    expect(r.after.targetTrace[0]!.skipIfResult).toBe(false);
    const fay = r.after.workers.find((w) => w.friendlyName === 'fay')!;
    expect(fay).toMatchObject({ activityName: 'Available' });
    expect(fay.cells[0]!.eligible).toBe(true);
    expect(eligible(r.before)).toEqual([]);
  });

  it('capacity goes up, but only on the changed worker', async () => {
    const r = await ask('chatCapacityFull', { workers: { [workerSid('ann')]: { capacity: 2 } } });
    expect(eligible(r.after)).toEqual(['ann']);
  });

  it('a channel is switched on', async () => {
    const r = await ask('wrongChannel', {
      workers: { [workerSid('ann')]: { channelAvailable: true } },
    });
    expect(eligible(r.after)).toEqual(['ann']);
  });

  it('the task changes: it enters the workflow afresh and can match another filter', async () => {
    const r = await ask('noSkillMatch', { task: { attributes: { required_skill: null } } });
    expect(r.before.filterTrace.find((f) => f.winner)?.friendlyName).toBe('Billing');
    expect(r.after.filterTrace.find((f) => f.winner)?.kind).toBe('default');
    expect(r.after.task).toMatchObject({ ageSeconds: 0, queueSid: null });
    expect(r.notes.join(' ')).toContain('as if it entered the workflow now');
  });

  it('nested attributes are set without touching their neighbours', async () => {
    const data = dataFor('noSkillMatch');
    data.workers[0]!.attributes = { contact: { region: 'emea', team: 'a' } };
    data.queues[0]!.targetWorkers = 'contact.region == "apac" AND contact.team == "a"';
    const { client } = fakeClient(data);
    const { d } = deps('noSkillMatch', { client });
    const changes = JSON.stringify({
      workers: { [data.workers[0]!.sid]: { attributes: { 'contact.region': 'apac' } } },
    });
    const r = await handleRoutingWhatIf({ Token: 't', taskSid, changes }, d);
    const after = (r.body as WhatIfResponse).after;
    expect(after.workers[0]!.attributes).toEqual({ contact: { region: 'apac', team: 'a' } });
    expect(after.queues[0]!.matchingWorkers).toBe(1);
  });

  it('never returns attributes the expressions do not read', async () => {
    const r = await ask('noSkillMatch', {
      workers: { [workerSid('ben')]: { attributes: { hobby: 'chess' } } },
    });
    expect(JSON.stringify(r)).not.toMatch(/example\.test|chess/);
  });
});

describe('bad requests', () => {
  it.each([
    [undefined, /at least one/],
    ['{}', /at least one/],
    ['{"workers":{}}', /at least one/],
    ['{oops', /not readable/],
    ['[]', /not readable/],
    ['{"workers":{"WK1":5}}', /not readable/],
    ['{"workers":{"WK1":{"capacity":-1}}}', /whole number/],
    ['{"workers":{"WK1":{"capacity":1.5}}}', /whole number/],
    ['{"task":{"attributes":{"a b":1}}}', /not a valid/],
    ['{"task":{"attributes":{"__proto__.x":1}}}', /not a valid/],
    ['{"task":{"attributes":{"a.constructor":1}}}', /not a valid/],
    ['x'.repeat(20_001), /too many/],
  ])('%.40s', (text, message) => {
    expect(() => parseChanges(text)).toThrow(BadChanges);
    expect(() => parseChanges(text)).toThrow(message);
  });

  it.each([
    [{ workers: { WK_gone: { capacity: 1 } } }, /workers no longer exists/],
    [{ workers: { [workerSid('ann')]: { activitySid: 'WA_gone' } } }, /activities no longer/],
  ])('names what no longer exists', async (changes, message) => {
    const { d } = deps('noSkillMatch');
    const r = await handleRoutingWhatIf(
      { Token: 't', taskSid, changes: JSON.stringify(changes) },
      d,
    );
    expect(r.status).toBe(400);
    expect((r.body as ErrorBody).error.message).toMatch(message);
  });

  it('needs the supervisor or admin role', async () => {
    const { d } = deps('noSkillMatch', {
      validateToken: async () => ({ valid: true, roles: ['agent'] }),
    });
    expect((await handleRoutingWhatIf({ Token: 't', taskSid, changes: '{}' }, d)).status).toBe(403);
  });
});
