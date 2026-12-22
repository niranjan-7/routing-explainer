import { buildReport, selectChannelCandidates } from '../src/report';
import type { RoutingReport } from '../src/types';
import { dataFor, workerSid } from './fixtures';

const report = (...args: Parameters<typeof dataFor>): RoutingReport =>
  buildReport(dataFor(...args));
const row = (r: RoutingReport, name: string) => r.workers.find((w) => w.friendlyName === name)!;
const cell = (r: RoutingReport, name: string, step: number) => row(r, name).cells[step]!;
const codes = (r: RoutingReport, name: string, step: number) =>
  cell(r, name, step).reasons.map((x) => x.code);

describe('noSkillMatch', () => {
  const r = report('noSkillMatch');

  it('traces the filters: Billing wins, the others fail with their clauses', () => {
    expect(r.filterTrace.map((f) => [f.friendlyName, f.matched, f.winner])).toEqual([
      ['Billing', true, true],
      ['Language', false, false],
      ['VIP', false, false],
      ['default_filter', false, false],
    ]);
    expect(r.filterTrace[1]?.failingClauses).toEqual([
      'language == \'fr\' (task.language = "en")',
      'language == \'de\' (task.language = "en")',
    ]);
  });

  it('traces both Billing steps, on the first', () => {
    expect(r.targetTrace.map((t) => [t.queueName, t.status])).toEqual([
      ['Billing', 'current'],
      ['General', 'upcoming'],
    ]);
    expect(r.targetTrace[0]).toMatchObject({
      queueTargetWorkers: 'skills HAS "billing"',
      targetExpression: 'task.required_skill IN worker.skills',
      combinedExpression: '(skills HAS "billing") AND (task.required_skill IN worker.skills)',
      timeoutSeconds: 3600,
      startsAtSeconds: 0,
      endsAtSeconds: 3600,
    });
    expect(r.targetTrace[1]).toMatchObject({ startsAtSeconds: 3600, endsAtSeconds: 10800 });
    expect(r.currentTargetIndex).toBe(0);
  });

  it('shows the failing clause with the worker value for every worker', () => {
    const c = cell(r, 'ann', 0).reasons[0];
    expect(c).toMatchObject({ code: 'expression_failed', scope: 'queue' });
    expect(c).toHaveProperty('clauses', [
      'skills HAS "billing" (worker.skills = ["support","sales"])',
    ]);
    expect(cell(r, 'ann', 0).eligible).toBe(false);
  });

  it('says nobody matches and flags the queue', () => {
    expect(r.verdict.eligibleWorkers).toBe(0);
    expect(r.verdict.summary).toMatch(
      /^0 workers can take this task right now \(step 1, queue Billing\)\./,
    );
    expect(r.verdict.summary).toContain('None of the 6 workers matches the expression');
    expect(r.queues[0]?.problems[0]).toMatch(/No worker in the workspace matches/);
    expect(r.warnings).toEqual([]);
  });
});

describe('allOffline', () => {
  const r = report('allOffline');

  it('matches the Language filter and skips the French step', () => {
    expect(r.filterTrace.find((f) => f.winner)?.friendlyName).toBe('Language');
    expect(r.targetTrace.map((t) => [t.queueName, t.status])).toEqual([
      ['French', 'skipped'],
      ['General', 'current'],
    ]);
    expect(r.targetTrace[0]).toMatchObject({
      skipIf: 'workers.available == 0',
      skipIfResult: true,
    });
    expect(r.currentTargetIndex).toBe(1);
    expect(r.warnings).toEqual([]); // agrees with the queue TaskRouter reports
  });

  it('shows that the only matching worker is Offline', () => {
    expect(codes(r, 'fay', 1)).toEqual(['activity_unavailable']);
    expect(cell(r, 'fay', 1).reasons[0]).toEqual({
      code: 'activity_unavailable',
      activityName: 'Offline',
    });
    expect(codes(r, 'ann', 1)).toEqual(['expression_failed']); // not French-speaking
  });

  it('writes the verdict', () => {
    expect(r.verdict.summary).toContain('0 workers can take this task');
    expect(r.verdict.summary).toContain('1 matches the expression but is Offline');
    expect(r.verdict.summary).toContain('Step 1 (French) was skipped by skip_if');
  });
});

describe('chatCapacityFull', () => {
  const r = report('chatCapacityFull');

  it('uses the default filter', () => {
    expect(r.filterTrace.filter((f) => f.winner).map((f) => f.kind)).toEqual(['default']);
    expect(r.targetTrace).toHaveLength(1);
    expect(r.targetTrace[0]).toMatchObject({
      queueName: 'General',
      status: 'current',
      timeoutSeconds: null,
    });
  });

  it('reports 1/1 chat capacity for ann and ben, Offline for eli and fay', () => {
    for (const n of ['ann', 'ben']) {
      expect(cell(r, n, 0).reasons).toEqual([
        { code: 'no_capacity', channel: 'chat', assigned: 1, configured: 1 },
      ]);
    }
    for (const n of ['eli', 'fay']) expect(codes(r, n, 0)).toEqual(['activity_unavailable']);
    expect(codes(r, 'dev', 0)).toEqual(['expression_failed']);
    // Reasons accumulate: cara fails the expression and is also Offline.
    expect(codes(r, 'cara', 0)).toEqual(['expression_failed', 'activity_unavailable']);
  });

  it('writes the verdict, including queue position', () => {
    expect(r.verdict.summary).toContain('0 workers can take this task');
    expect(r.verdict.summary).toContain('2 match the expression but are Offline');
    expect(r.verdict.summary).toContain('2 are at chat capacity');
    // allOffline was created earlier and is also waiting in General.
    expect(r.queues[0]).toMatchObject({ position: 2, tasksAhead: 1 });
  });
});

describe('wrongChannel', () => {
  const r = report('wrongChannel');

  it('shows both channel reasons on sms', () => {
    expect(cell(r, 'ann', 0).reasons).toEqual([{ code: 'channel_unavailable', channel: 'sms' }]);
    expect(cell(r, 'ben', 0).reasons).toEqual([
      { code: 'no_capacity', channel: 'sms', assigned: 0, configured: 0 },
    ]);
  });

  it('flags the channel mismatch on the queue and in the verdict', () => {
    expect(r.queues[0]?.problems.join(' ')).toMatch(
      /No available matching worker is set up to take sms tasks/,
    );
    expect(r.verdict.summary).toContain('1 is at sms capacity');
    expect(r.verdict.summary).toContain('1 has the sms channel unavailable');
    expect(r.task.channel).toBe('sms');
  });
});

describe('backlog', () => {
  const r = report('backlog');

  it('matches VIP, and dev passes both expressions but is at chat capacity', () => {
    expect(r.filterTrace.find((f) => f.winner)?.friendlyName).toBe('VIP');
    expect(cell(r, 'dev', 0).reasons).toEqual([
      { code: 'no_capacity', channel: 'chat', assigned: 1, configured: 1 },
    ]);
    expect(codes(r, 'fay', 0)).toEqual(['expression_failed', 'activity_unavailable']); // no vip skill, and Offline
  });

  it('puts the task 4th in the VIP queue', () => {
    expect(r.queues[0]).toMatchObject({ name: 'VIP', position: 4, tasksAhead: 3 });
    expect(r.queues[0]?.problems.join(' ')).toContain('3 older tasks are ahead');
    expect(r.verdict.summary).toContain('The task is #4 in the queue (3 tasks are ahead)');
    expect(r.verdict.summary).toContain('1 is at chat capacity');
  });
});

describe('privacy: only referenced attributes are returned', () => {
  it('omits worker attributes no expression reads (email, and level when unused)', () => {
    const r = report('noSkillMatch');
    for (const w of r.workers) expect(Object.keys(w.attributes)).toEqual(['skills']);
    expect(JSON.stringify(r)).not.toContain('example.test');
  });

  it('includes level when a target expression reads it', () => {
    const r = report('backlog');
    expect(Object.keys(row(r, 'dev').attributes).sort()).toEqual(['level', 'skills']);
  });

  it('returns only referenced task attributes', () => {
    const r = report('noSkillMatch');
    expect(r.task.attributes).toEqual({ required_skill: 'billing', language: 'en' });
    expect(r.task.attributes).not.toHaveProperty('type');
  });
});

describe('selectChannelCandidates', () => {
  it('only looks up workers that pass the expressions and are in an available activity', () => {
    expect(selectChannelCandidates(dataFor('chatCapacityFull')).sort()).toEqual([
      workerSid('ann'),
      workerSid('ben'),
    ]);
    expect(selectChannelCandidates(dataFor('noSkillMatch'))).toEqual([]);
  });
});

describe('current step and actual queue', () => {
  it('uses the time-based step when it agrees with TaskRouter', () => {
    const r = report('noSkillMatch', { ageSeconds: 4000, queue: 'general' });
    expect(r.currentTargetIndex).toBe(1);
    expect(r.targetTrace.map((t) => t.status)).toEqual(['passed', 'current']);
    expect(r.warnings).toEqual([]);
  });

  it("trusts TaskRouter's queue over the time estimate and warns", () => {
    const r = report('noSkillMatch', { ageSeconds: 4000, queue: 'billing' });
    expect(r.currentTargetIndex).toBe(0);
    expect(r.warnings[0]).toMatch(/TaskRouter reports the task in queue Billing; using step 1/);
  });

  it('warns when the actual queue is not a target of the matching filter', () => {
    const r = report('noSkillMatch', { queue: 'vip' });
    expect(r.warnings.join(' ')).toMatch(/not a step of a matching filter/);
  });

  it('reports no active step when the task outlived every timeout', () => {
    const r = report('noSkillMatch', { ageSeconds: 99999, queue: 'general' });
    expect(r.currentTargetIndex).toBe(1); // actual queue pins it to General
    const r2 = buildReport({ ...dataFor('noSkillMatch', { ageSeconds: 99999, queue: null }) });
    expect(r2.currentTargetIndex).toBeNull();
    expect(r2.verdict.summary).toMatch(/no active routing step/);
  });

  it('explains non-pending tasks instead of pretending they are stuck', () => {
    const r = report('chatCapacityFull', { status: 'assigned', queue: null });
    expect(r.verdict.summary).toMatch(/^This task is assigned; nothing is waiting/);
  });
});

describe('falling through to later filters (observed on live TaskRouter)', () => {
  type Target = { queue: string; timeout?: number; skip_if?: string };
  /** Two filters that both match, then a default; the task has nobody to take it. */
  const run = (first: Target[], ageSeconds: number, second = 'required_skill == "billing"') => {
    const data = dataFor('noSkillMatch', { ageSeconds, queue: null });
    data.workflow.configuration = {
      task_routing: {
        filters: [
          { filter_friendly_name: 'One', expression: '1 == 1', targets: first },
          {
            filter_friendly_name: 'Two',
            expression: second,
            targets: [{ queue: 'TQ_billing', skip_if: 'workers.available > 99' }],
          },
        ],
        default_filter: { queue: 'TQ_general' },
      },
    };
    const r = buildReport(data);
    return { r, at: r.currentTargetIndex === null ? null : r.targetTrace[r.currentTargetIndex] };
  };
  const SKIP = '1 == 1';

  it('goes to the next matching filter when the last step is skipped', () => {
    const { r, at } = run([{ queue: 'TQ_billing', timeout: 100, skip_if: SKIP }], 10);
    expect(at).toMatchObject({ filterName: 'Two', status: 'current' });
    expect(r.targetTrace[0]!.status).toBe('skipped');
    expect(r.filterTrace.map((f) => [f.winner, f.fallback])).toEqual([
      [true, false],
      [false, true],
      [false, true],
    ]);
  });

  it('goes to the default filter when no other filter matches', () => {
    const { at } = run([{ queue: 'TQ_billing', skip_if: SKIP }], 10, 'language == "xx"');
    expect(at).toMatchObject({ filterIndex: null, queueName: 'General' });
  });

  it('is canceled when the last step times out, even if a later filter matches', () => {
    const { r, at } = run([{ queue: 'TQ_billing', timeout: 100 }], 200);
    expect(at).toBeNull();
    expect(r.targetTrace).toHaveLength(1);
    const skippable = run(
      [{ queue: 'TQ_billing', timeout: 100, skip_if: 'workers.available > 99' }],
      200,
    );
    expect(skippable.at).toBeNull();
    expect(skippable.r.targetTrace.map((t) => t.status)).toEqual([
      'passed',
      'upcoming',
      'upcoming',
    ]);
  });

  it('still reaches it when an earlier step timed out and the last one is skipped', () => {
    const steps = [
      { queue: 'TQ_billing', timeout: 100 },
      { queue: 'TQ_billing', timeout: 100, skip_if: SKIP },
    ];
    expect(run(steps, 50).at).toMatchObject({ index: 0 });
    expect(run(steps, 150).at).toMatchObject({ filterName: 'Two', startsAtSeconds: 100 });
  });
});

describe('robustness', () => {
  it('survives an unparsable filter expression', () => {
    const data = dataFor('noSkillMatch');
    (
      data.workflow.configuration as { task_routing: { filters: { expression: string }[] } }
    ).task_routing.filters[0]!.expression = 'language ==';
    const r = buildReport(data);
    expect(r.filterTrace[0]).toMatchObject({ matched: false });
    expect(r.filterTrace[0]?.parseError).toMatch(/Unexpected end of expression/);
    expect(r.filterTrace.find((f) => f.winner)?.kind).toBe('default');
  });

  it('rejects a workflow without task_routing', () => {
    const data = dataFor('noSkillMatch');
    data.workflow.configuration = {};
    expect(() => buildReport(data)).toThrow(/no task_routing/);
  });

  it('builds a 500-worker report quickly (CPU part of the 10s budget)', () => {
    const data = dataFor('chatCapacityFull');
    const base = data.workers[0]!;
    for (let i = 0; i < 500; i++) {
      data.workers.push({ ...base, sid: `WK_x${i}`, friendlyName: `w${i}` });
      data.workerChannels[`WK_x${i}`] = { assigned: 0, configured: 1, available: true };
    }
    const t0 = Date.now();
    const r = buildReport(data);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.workers).toHaveLength(506);
    expect(r.verdict.eligibleWorkers).toBe(500);
  });
});
