import { evaluate, parse, type Value } from '@routing-explainer/expr';
import {
  BACKLOG,
  buildWorkflowConfiguration,
  FILLERS,
  QUEUES,
  SCENARIOS,
  TASK_CHANNELS,
  WORKERS,
  type DemoWorker,
  type QueueKey,
  type ScenarioKey,
} from '../lib/demo-plan';

const queueSids = Object.fromEntries(
  (Object.keys(QUEUES) as QueueKey[]).map((k) => [k, `TQ_${k}`]),
) as Record<QueueKey, string>;
const sidToKey = Object.fromEntries(Object.entries(queueSids).map(([k, v]) => [v, k])) as Record<
  string,
  QueueKey
>;
const config = buildWorkflowConfiguration(queueSids);
const { filters, default_filter } = config.task_routing;

const workerCtx = (w: DemoWorker): Record<string, Value> => ({
  friendly_name: w.name,
  activity_name: w.activity,
  skills: w.skills,
  languages: w.languages,
  level: w.level,
});
const scenario = (key: ScenarioKey) => SCENARIOS.find((s) => s.key === key)!;
const inQueue = (q: QueueKey) =>
  WORKERS.filter(
    (w) =>
      evaluate(parse(QUEUES[q].targetWorkers), { bareScope: 'worker', worker: workerCtx(w) })
        .result,
  );
const passesTarget = (expr: string | undefined, w: DemoWorker, task: Record<string, Value>) =>
  expr === undefined ||
  evaluate(parse(expr), { bareScope: 'strict', task, worker: workerCtx(w) }).result;
const matchedFilter = (task: Record<string, Value>) =>
  filters.find((f) => evaluate(parse(f.expression), { bareScope: 'task', task }).result);
const names = (ws: DemoWorker[]) => ws.map((w) => w.name).sort();

describe('workflow configuration', () => {
  it('has 3 filters with multi-step targets, one skip_if, and a default filter', () => {
    expect(filters).toHaveLength(3);
    for (const f of filters) expect(f.targets.length).toBeGreaterThanOrEqual(2);
    expect(filters.flatMap((f) => f.targets).filter((t) => t.skip_if)).toHaveLength(1);
    expect(default_filter).toEqual({ queue: 'TQ_general' });
  });

  it('uses positive integer timeouts, and none on default_filter (docs)', () => {
    for (const t of filters.flatMap((f) => f.targets)) {
      expect(Number.isInteger(t.timeout) && (t.timeout as number) > 0).toBe(true);
    }
    expect(Object.keys(default_filter)).toEqual(['queue']);
  });

  it('round-trips as JSON with snake_case keys', () => {
    const parsed = JSON.parse(JSON.stringify(config));
    expect(Object.keys(parsed)).toEqual(['task_routing']);
    expect(Object.keys(parsed.task_routing)).toEqual(['filters', 'default_filter']);
  });
});

describe('every expression parses with the expr engine', () => {
  const all: [string, string][] = [
    ...Object.values(QUEUES).map((q): [string, string] => [
      `queue ${q.friendlyName}`,
      q.targetWorkers,
    ]),
    ...filters.map((f): [string, string] => [`filter ${f.filter_friendly_name}`, f.expression]),
    ...filters.flatMap((f) =>
      f.targets.flatMap((t, i): [string, string][] => [
        ...(t.expression
          ? [[`${f.filter_friendly_name} target ${i} expression`, t.expression] as [string, string]]
          : []),
        ...(t.skip_if
          ? [[`${f.filter_friendly_name} target ${i} skip_if`, t.skip_if] as [string, string]]
          : []),
      ]),
    ),
  ];
  it.each(all)('%s', (_label, expr) => {
    expect(() => parse(expr)).not.toThrow();
  });

  it('target expressions use no bare identifiers (docs require task./worker. prefixes)', () => {
    for (const t of filters.flatMap((f) => f.targets)) {
      if (!t.expression) continue;
      const { trace } = evaluate(parse(t.expression), {
        bareScope: 'strict',
        task: { required_skill: 'x', language: 'x' },
        worker: { skills: [], languages: [], level: 0 },
      });
      const stack = [trace];
      while (stack.length) {
        const n = stack.pop()!;
        expect(n.note).toBeUndefined();
        stack.push(...n.children);
      }
    }
  });
});

describe('names and attribute values avoid hyphens (docs warning)', () => {
  it('has none', () => {
    const strings = [
      ...WORKERS.flatMap((w) => [w.name, ...w.skills, ...w.languages]),
      ...TASK_CHANNELS,
      ...[...FILLERS, ...BACKLOG, ...SCENARIOS].flatMap((t) =>
        Object.values(t.attributes).filter((v): v is string => typeof v === 'string'),
      ),
    ];
    for (const s of strings) expect(s).not.toContain('-');
  });
});

describe('each scenario is stuck for its intended reason (checked with the expr engine)', () => {
  it('noSkillMatch: Billing filter, nobody has the skill in either step', () => {
    const task = scenario('noSkillMatch').attributes;
    const f = matchedFilter(task);
    expect(f?.filter_friendly_name).toBe('Billing');
    for (const t of f!.targets) {
      const eligible = inQueue(sidToKey[t.queue]!).filter((w) =>
        passesTarget(t.expression, w, task),
      );
      expect(eligible).toEqual([]);
    }
  });

  it('allOffline: step 1 is skipped (no available workers) and step 2 only matches an Offline worker', () => {
    const task = scenario('allOffline').attributes;
    const f = matchedFilter(task)!;
    expect(f.filter_friendly_name).toBe('Language');
    const [step1, step2] = f.targets;
    const availableInStep1 = inQueue(sidToKey[step1!.queue]!).filter(
      (w) => w.activity === 'Available',
    );
    expect(
      evaluate(parse(step1!.skip_if!), {
        bareScope: 'strict',
        workers: { available: availableInStep1.length },
      }).result,
    ).toBe(true);
    const matching = inQueue(sidToKey[step2!.queue]!).filter((w) =>
      passesTarget(step2!.expression, w, task),
    );
    expect(names(matching)).toEqual(['fay']);
    expect(matching.every((w) => w.activity === 'Offline')).toBe(true);
  });

  it('chatCapacityFull: available matching workers are exactly filled by the general fillers', () => {
    const task = scenario('chatCapacityFull').attributes;
    expect(matchedFilter(task)).toBeUndefined();
    const matching = inQueue('general');
    const available = matching.filter((w) => w.activity === 'Available');
    expect(names(available)).toEqual(['ann', 'ben']);
    expect(names(matching.filter((w) => w.activity === 'Offline'))).toEqual(['eli', 'fay']);
    for (const w of available)
      expect(w.channels.chat ?? { capacity: 1 }).toMatchObject({ capacity: 1 });
    const generalFillers = FILLERS.filter((f) => matchedFilter(f.attributes) === undefined);
    expect(generalFillers).toHaveLength(available.length);
  });

  it('wrongChannel: available matching workers cannot take sms (unavailable or capacity 0)', () => {
    const s = scenario('wrongChannel');
    expect(s.channel).toBe('sms');
    expect(matchedFilter(s.attributes)).toBeUndefined();
    const available = inQueue('general').filter((w) => w.activity === 'Available');
    expect(available.length).toBeGreaterThan(0);
    for (const w of available) {
      const sms = w.channels.sms ?? { capacity: 1, available: true };
      expect(!sms.available || sms.capacity === 0).toBe(true);
    }
    // Both documented reasons are represented.
    const reasons = available.map((w) =>
      w.channels.sms?.available === false ? 'unavailable' : 'capacity0',
    );
    expect(new Set(reasons)).toEqual(new Set(['unavailable', 'capacity0']));
  });

  it('backlog: VIP step 1 is eligible only for dev, who is filled, with 3 tasks ahead', () => {
    const task = scenario('backlog').attributes;
    const f = matchedFilter(task)!;
    expect(f.filter_friendly_name).toBe('VIP');
    const step = f.targets[0]!;
    const eligible = inQueue(sidToKey[step.queue]!).filter((w) =>
      passesTarget(step.expression, w, task),
    );
    expect(names(eligible)).toEqual(['dev']);
    expect(eligible[0]!.activity).toBe('Available');
    const vipFillers = FILLERS.filter(
      (x) => matchedFilter(x.attributes)?.filter_friendly_name === 'VIP',
    );
    expect(vipFillers).toHaveLength(1);
    expect(BACKLOG).toHaveLength(3);
    for (const b of BACKLOG) expect(matchedFilter(b.attributes)?.filter_friendly_name).toBe('VIP');
  });

  it('fillers and backlog are not mistaken for the other scenarios', () => {
    for (const f of FILLERS.filter((x) => !x.attributes.customer_tier)) {
      expect(matchedFilter(f.attributes)).toBeUndefined();
      expect(f.channel).toBe('chat');
    }
  });
});
