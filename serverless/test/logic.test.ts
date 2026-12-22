import { evaluate, parse, type Value } from '@routing-explainer/expr';
import { conjunctions, implies, impossible } from '../src/logic';

const never = (e: string) => conjunctions(parse(e), 'task')!.every(impossible);
const covers = (wide: string, narrow: string) =>
  conjunctions(parse(narrow), 'task')!.every(
    (c) => impossible(c) || implies(c, parse(wide), 'task'),
  );

describe('impossible', () => {
  it.each([
    'a == "x" AND a == "y"',
    'a == 1 AND a == 2',
    'a == true AND a == false',
    'a > 5 AND a < 3',
    'a > 5 AND a <= 5',
    '5 < a AND 5 >= a',
    'a IN ["x", "y"] AND a == "z"',
    'a IN []',
    'a == "x" AND a != "x"',
    'a == 5 AND a > 9',
    '1 == 2',
    '(a == "x" OR a == "y") AND a == "z"',
    'a == "x" AND task.a == "y"',
    'a == "x" AND b == 1 AND b == 2',
  ])('%s', (e) => expect(never(e)).toBe(true));

  it.each([
    'a == "x" OR a == "y"',
    'a == 5 AND a == "5"',
    'a == "5" AND a == "5.0"', // the number 5 equals both
    'a == 5 AND a NOT IN [5]', // the text "5" does both
    'a HAS "x" AND a HAS "y"',
    'a >= 5 AND a <= 5',
    'a != "x" AND a != "y"',
    'a CONTAINS "x" AND a == "X"',
    'a.b == "x" AND a.c == "y"',
    'a == b AND a == "x"',
  ])('not %s', (e) => expect(never(e)).toBe(false));
});

describe('implies', () => {
  it.each([
    ['1 == 1', 'a == "x"'],
    ['a == "x"', 'a == "x" AND b > 2'],
    ['a == "x" OR a == "y"', 'a == "y"'],
    ['a IN ["x", "y"]', 'a == "x"'],
    ['b > 100', 'b >= 1000'],
    ['b >= 5', '5 < b'],
    ['b <= 5', 'b < 5'],
    ['a != "x"', 'a == "y"'],
    ['a HAS "x"', 'a HAS "x" AND a HAS "y"'],
    ['task.a == "x"', 'a == "x"'],
    ['a == b', 'a == b AND c == 1'],
  ])('%s covers %s', (wide, narrow) => expect(covers(wide, narrow)).toBe(true));

  it.each([
    ['a == "x"', 'a == "y"'],
    ['a == "x" AND b == 1', 'a == "x"'],
    ['b > 1000', 'b > 100'],
    ['b > 5', 'b >= 5'],
    ['b != "5"', 'b == 5'],
    ['a IN ["x"]', 'a HAS "x"'], // a list with x
  ])('%s does not cover %s', (wide, narrow) => expect(covers(wide, narrow)).toBe(false));

  it('gives up on huge expressions instead of hanging', () => {
    const e = Array.from({ length: 12 }, (_x, i) => `(a${i} == 1 OR b${i} == 1)`).join(' AND ');
    expect(conjunctions(parse(e), 'task')).toBeNull();
  });
});

describe('soundness: random tasks never contradict a conclusion', () => {
  let seed = 20261222;
  const rnd = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
  const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)] as T;
  const LITERALS = ['1', '2', '5', '"1"', '"5"', '"5.0"', '"x"', '"X"', 'true', 'false'];
  const VALUES: Value[] = [
    ...[null, 0, 1, 1.5, 2, 3, 5, 6, '1', '2', '5', '5.0', '05', 'x', 'X', 'xy', '', true, false],
    ...[[], [1], [5], ['5'], ['x'], ['x', 5], [true], { x: 1 }],
  ];
  const OPS = ['==', '!=', '<', '<=', '>', '>=', 'HAS', 'CONTAINS', 'IN', 'NOT IN'];
  const atom = (): string => {
    const id = pick(['a', 'b', 'task.a']);
    const kind = rnd(10);
    if (kind === 0) return `${id} ${pick(['IN', 'NOT IN'])} [${pick(LITERALS)}, ${pick(LITERALS)}]`;
    if (kind === 1) return `${pick(LITERALS)} ${pick(OPS)} ${id}`;
    if (kind === 2) return id;
    if (kind === 3) return 'a == b';
    return `${id} ${pick(OPS)} ${pick(LITERALS)}`;
  };
  const expr = (depth: number): string =>
    depth === 0 || rnd(3) === 0
      ? atom()
      : `(${expr(depth - 1)} ${pick(['AND', 'AND', 'OR'])} ${expr(depth - 1)})`;
  const tasks = VALUES.flatMap((a) => VALUES.map((b) => ({ a, b }) as Record<string, Value>));
  const test = (e: string, task: Record<string, Value>) =>
    evaluate(parse(e), { bareScope: 'task', task }).result;

  it('holds for 6000 random pairs of expressions', () => {
    let impossibles = 0;
    let covered = 0;
    for (let i = 0; i < 6000; i++) {
      const narrow = expr(2);
      const wide = expr(1);
      if (never(narrow)) {
        impossibles++;
        const hit = tasks.find((t) => test(narrow, t));
        if (hit) throw new Error(`"${narrow}" is possible: ${JSON.stringify(hit)}`);
      } else if (covers(wide, narrow)) {
        covered++;
        const hit = tasks.find((t) => test(narrow, t) && !test(wide, t));
        if (hit) throw new Error(`"${wide}" misses "${narrow}": ${JSON.stringify(hit)}`);
      }
    }
    // Otherwise the test would prove nothing.
    expect(impossibles).toBeGreaterThan(200);
    expect(covered).toBeGreaterThan(200);
  });
});
