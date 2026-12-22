import type { Twilio } from 'twilio';
import { buildComplexConfiguration, COMPLEX_QUEUES } from '../../scripts/lib/complex-plan';
import { handleRoutingLint, type HandlerDeps } from '../src/handler';
import { closest, lint } from '../src/lint';
import type { ErrorBody, LintReport } from '../src/types';
import { dataFor } from './fixtures';
import { ACTIVITY, brokenWorkspace, workspace } from './lint-fixtures';

const q = 'WQ_support';
const DEFAULT = { default_filter: { queue: q } };
const rules = (r: LintReport) => r.findings.map((f) => f.rule);
const lintFilters = (filters: unknown[], over = {}) =>
  lint(workspace({ filters, ...DEFAULT }, over));
const filter = (expression: string, targets: unknown[] = [{ queue: q, timeout: 60 }]) => ({
  filter_friendly_name: expression.slice(0, 12),
  expression,
  targets,
});

describe('lint', () => {
  it('finds nothing wrong in a healthy workspace', () => {
    const r = lintFilters([
      filter('department == "support"', [
        {
          queue: q,
          expression: 'worker.level >= 2',
          timeout: 30,
          skip_if: 'workers.available == 0',
        },
        { expression: 'worker.contact.region == "emea" OR task.language == "en"' },
      ]),
      filter('amount > 5'),
    ]);
    expect(r.findings).toEqual([]);
    expect(r).toMatchObject({
      workflowCount: 1,
      queueCount: 1,
      workerCount: 2,
      taskSampleCount: 1,
    });
  });

  it('reports conditions that contradict each other', () => {
    const r = lintFilters([filter('department == "a" AND department == "b"')]);
    expect(rules(r)).toEqual(['filter_never_matches']);
  });

  describe('filters covered by an earlier one', () => {
    const narrow = filter('department == "support" AND amount > 5');
    it('are never reached if nothing leads out of the earlier one', () => {
      const r = lintFilters([filter('department == "support"', [{ queue: q }]), narrow]);
      expect(rules(r)).toEqual(['filter_never_reached']);
      expect(r.findings[0]!.message).toContain('department =');
    });
    it('are never reached through a timeout: TaskRouter cancels the task (seen live)', () => {
      const r = lintFilters([filter('department == "support"'), narrow]);
      expect(rules(r)).toEqual(['filter_never_reached']);
    });
    it('are fine if the last step of the earlier one can be skipped', () => {
      const skippable = [{ queue: q, timeout: 60, skip_if: '1 == 1' }];
      const r = lintFilters([filter('department == "support"', skippable), narrow]);
      expect(rules(r)).toEqual([]);
    });
    it('are found when two earlier filters cover it together', () => {
      const r = lintFilters([
        filter('language == "en"', [{ queue: q }]),
        filter('language == "fr"', [{ queue: q }]),
        filter('language IN ["en"] OR language == "fr"'),
      ]);
      expect(rules(r)).toEqual(['filter_never_reached']);
    });
  });

  it('reports steps after one with no timeout and no skip rule', () => {
    const r = lintFilters([filter('amount > 5', [{ queue: q }, { queue: q }, { queue: q }])]);
    expect(rules(r)).toEqual(['step_never_reached', 'step_never_reached']);
    expect(r.findings[0]!.location).toContain('step 2');
  });

  it('reports a step that clashes with its queue or filter', () => {
    const inQueue = lintFilters(
      [filter('amount > 5', [{ queue: q, expression: 'worker.level < 2' }])],
      { queues: [{ ...workspace({}).queues[0]!, targetWorkers: 'level >= 2' }] },
    );
    expect(inQueue.findings).toMatchObject([{ rule: 'step_never_matches', certainty: 'certain' }]);
    const inFilter = lintFilters([
      filter('department == "support"', [{ queue: q, expression: 'task.department == "sales"' }]),
    ]);
    expect(inFilter.findings).toMatchObject([
      { rule: 'step_never_matches', certainty: 'possible' },
    ]);
  });

  it('reports queues and steps nobody matches', () => {
    const r = lintFilters([
      filter('amount > 5', [{ queue: q, expression: 'worker.level > 3', timeout: 5 }]),
    ]);
    expect(rules(r)).toEqual(['step_no_workers']);

    const queues = [
      ...workspace({}).queues,
      {
        ...workspace({}).queues[0]!,
        sid: 'WQ_idle',
        friendlyName: 'Idle',
        targetWorkers: 'level > 9',
      },
    ];
    expect(lintFilters([], { queues }).findings).toMatchObject([
      { rule: 'queue_no_workers', severity: 'info' },
    ]);
    const used = lintFilters([filter('amount > 5', [{ queue: 'WQ_idle', timeout: 5 }])], {
      queues,
    });
    expect(used.findings).toMatchObject([{ rule: 'queue_no_workers', severity: 'warning' }]);
  });

  it('suggests the right spelling for attributes and values', () => {
    const r = lintFilters([
      filter('departmnet == "support" AND colour == "red"', [
        { queue: q, expression: 'worker.contact.regoin == "emea" OR worker.skills HAS "Billing"' },
      ]),
    ]);
    const hints = Object.fromEntries(r.findings.map((f) => [f.rule + f.severity, f.hint]));
    expect(hints['unknown_task_attributewarning']).toContain('"department"');
    expect(hints['unknown_worker_attributewarning']).toContain('"contact.region"');
    expect(hints['unknown_worker_valuewarning']).toContain('"billing"');
    expect(r.findings.find((f) => f.severity === 'info')!.message).toContain('"colour"');
    const guesses = r.findings.filter((f) => f.rule.startsWith('unknown_'));
    expect(guesses.every((f) => f.certainty === 'possible')).toBe(true);
    // The misspelling's effect is reported too.
    expect(rules(r)).toContain('step_no_workers');
  });

  it('does not guess about attributes when there is nothing to compare with', () => {
    const r = lintFilters([filter('anything == 1')], { taskAttributes: [], workers: [] });
    expect(r.findings).toEqual([]);
  });

  it('does not call queues or activities missing when their lists were not available', () => {
    const filters = [
      filter('amount > 5', [
        { queue: 'WQ_x', timeout: 5, skip_if: `workers.WA${'b'.repeat(32)} == 0` },
      ]),
    ];
    const none = { queues: [], activities: [], workers: [], taskAttributes: [] };
    const unknown = { queues: true, activities: true };
    expect(rules(lintFilters(filters, none))).toContain('unknown_queue');
    expect(rules(lintFilters(filters, { ...none, unknown }))).toEqual([]);
    const noQueue = [filter('amount > 5', [{ timeout: 5 }])];
    expect(rules(lintFilters(noQueue, { ...none, unknown }))).toEqual(['unknown_queue']);
  });

  it('checks skip rules', () => {
    const other = 'WA' + 'b'.repeat(32);
    const skip = (skip_if: string) =>
      rules(lintFilters([filter('amount > 5', [{ queue: q, skip_if }])]));
    expect(skip('1 == 1')).toEqual([]);
    expect(skip(`workers.${ACTIVITY} == 0`)).toEqual([]);
    expect(skip(`workers.${other} == 0`)).toEqual(['unknown_activity']);
    expect(skip('workers.busy == 0')).toEqual(['unknown_skip_variable']);
    expect(skip('workers.available ==')).toEqual(['broken_expression']);
  });

  it('reports broken pieces of configuration without throwing', () => {
    const r = lintFilters([
      filter('department =='),
      filter('amount > 5', []),
      filter('amount == 6', [{ queue: 'WQ_gone', timeout: 5 }]),
      filter('amount == 7', [{ queue: q, expression: 'level > 2', timeout: 5 }]),
      { targets: [{ timeout: 5 }] },
    ]);
    expect(rules(r).sort()).toEqual([
      'broken_expression',
      'broken_expression',
      'filter_without_steps',
      'unknown_queue',
      'unknown_queue',
      'unprefixed_attribute',
    ]);
    expect(rules(lint(workspace({ filters: [] })))).toEqual(['missing_default_filter']);
    const odd = ['[]', '{"filters":{}}', '{"filters":[1]}', '{"filters":[{"targets":{}}]}'];
    const shapes = odd.map((r) => `{"task_routing":${r}}`);
    for (const configuration of ['{oops', '{}', 'null', ...shapes]) {
      const w = [{ sid: 'WW1', friendlyName: 'Main', configuration }];
      expect(rules(lint(workspace({}, { workflows: w })))).toEqual(['invalid_config']);
    }
  });

  it('explains curly quotes pasted from a document', () => {
    const r = lintFilters([filter('language == \u2018en\u2019')]);
    expect(r.findings).toMatchObject([
      { rule: 'broken_expression', hint: expect.stringContaining('straight quotes') },
    ]);
  });

  it('sorts problems first', () => {
    const severities = lint(brokenWorkspace()).findings.map((f) => f.severity);
    const order = ['error', 'warning', 'info'];
    expect(severities).toEqual([...severities].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
    expect(new Set(severities).size).toBeGreaterThan(1);
  });

  it('calls nothing in the working demo workflows a certain error', () => {
    const d = dataFor('noSkillMatch');
    const keys = Object.keys(COMPLEX_QUEUES) as (keyof typeof COMPLEX_QUEUES)[];
    const sids = Object.fromEntries(keys.map((k) => [k, k])) as Record<
      (typeof keys)[number],
      string
    >;
    const base = d.queues[0]!;
    const r = lint({
      ...d,
      queues: [...d.queues, ...keys.map((k) => ({ ...base, sid: k, ...COMPLEX_QUEUES[k] }))],
      workflows: [d.workflow.configuration, buildComplexConfiguration(sids)].map((c, i) => ({
        sid: `WW${i}`,
        friendlyName: `${i}`,
        configuration: JSON.stringify(c),
      })),
      taskAttributes: [d.task.attributes],
    });
    expect(r.findings.filter((f) => f.severity === 'error')).toEqual([]);
    // Nobody in the demo has the billing skill: that is the point of the noSkillMatch scenario.
    expect(r.findings).toContainEqual(
      expect.objectContaining({ rule: 'queue_no_workers', location: 'Queue "Billing"' }),
    );
  });
});

describe('closest', () => {
  it.each([
    ['skils', ['skills', 'level'], 'skills'],
    ['Region', ['region'], 'region'],
    ['first_name', ['firstName'], 'firstName'],
    ['en', ['es', 'fr'], null],
    ['NY', ['NJ'], null],
    ['department', ['language'], null],
  ])('%s in %j -> %s', (w, known, want) => expect(closest(w, known)).toBe(want));
});

describe('handleRoutingLint', () => {
  const data = brokenWorkspace();
  const client = {
    taskrouter: {
      v1: {
        workspaces: () => ({
          taskQueues: { list: async () => data.queues },
          activities: { list: async () => data.activities },
          workers: {
            list: async () =>
              data.workers.map((w) => ({ ...w, attributes: JSON.stringify(w.attributes) })),
          },
          workflows: { list: async () => data.workflows },
          tasks: {
            list: async () => data.taskAttributes.map((a) => ({ attributes: JSON.stringify(a) })),
          },
        }),
      },
    },
  } as unknown as Twilio;
  const now = new Date('2026-12-22T10:00:00Z');
  const deps = (roles: string[]): HandlerDeps => ({
    validateToken: async () => ({ valid: true, roles }),
    client,
    workspaceSid: 'WSdemo',
    now: () => now,
  });

  it('reads the workspace and returns the findings', async () => {
    const r = await handleRoutingLint({ Token: 't' }, deps(['supervisor']));
    expect(r).toEqual({ status: 200, body: lint(data, now) });
  });

  it('needs a token and the supervisor or admin role', async () => {
    expect((await handleRoutingLint({}, deps(['admin']))).status).toBe(401);
    const r = await handleRoutingLint({ Token: 't' }, deps(['agent']));
    expect(r.status).toBe(403);
    expect((r.body as ErrorBody).error.code).toBe('forbidden');
  });
});
