import { evaluate, parse, type Value } from '@routing-explainer/expr';
import {
  buildComplexConfiguration,
  COMPLEX_QUEUES,
  COMPLEX_SCENARIOS,
  COMPLEX_WORKERS,
  type ComplexQueueKey,
  type ComplexWorker,
} from '../lib/complex-plan';
import { QUEUES, WORKERS } from '../lib/demo-plan';

const keys = Object.keys(COMPLEX_QUEUES) as ComplexQueueKey[];
const { filters } = buildComplexConfiguration(
  Object.fromEntries(keys.map((k) => [k, k])) as Record<ComplexQueueKey, string>,
).task_routing;

const attrs = (w: ComplexWorker): Record<string, Value> => ({
  friendly_name: w.name,
  skills: w.skills,
  languages: w.languages,
  level: w.level,
  licenses: w.licenses,
});
const inQueue = (expr: string, worker: Record<string, Value>) =>
  evaluate(parse(expr), { bareScope: 'worker', worker }).result;

describe('complex workflow', () => {
  it('shares no workers with the basic demo queues, in either direction', () => {
    for (const w of COMPLEX_WORKERS)
      for (const q of Object.values(QUEUES)) expect(inQueue(q.targetWorkers, attrs(w))).toBe(false);
    for (const w of WORKERS)
      for (const q of Object.values(COMPLEX_QUEUES))
        expect(
          inQueue(q.targetWorkers, { skills: w.skills, languages: w.languages, level: w.level }),
        ).toBe(false);
  });

  it.each(COMPLEX_SCENARIOS)(
    '$key matches its filter, step and workers',
    ({ attributes, expected }) => {
      const task = attributes as Record<string, Value>;
      const f = filters.find(
        (x) => evaluate(parse(x.expression), { bareScope: 'task', task }).result,
      );
      expect(f?.filter_friendly_name).toBe(expected.filter);
      const target = f!.targets[expected.step - 1]!;
      const queue = COMPLEX_QUEUES[target.queue as ComplexQueueKey];
      expect(queue.friendlyName).toBe(expected.queue);
      const matching = COMPLEX_WORKERS.filter(
        (w) =>
          inQueue(queue.targetWorkers, attrs(w)) &&
          (!target.expression ||
            evaluate(parse(target.expression), { bareScope: 'strict', task, worker: attrs(w) })
              .result),
      );
      expect(matching.map((w) => w.name)).toEqual(Object.keys(expected.near));
    },
  );
});
