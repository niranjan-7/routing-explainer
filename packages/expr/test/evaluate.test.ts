import { evaluate, parse, type EvalContext } from '../src';
import { strictCtx, taskCtx, workerCtx } from './fixtures';

const run = (expr: string, ctx: EvalContext) => evaluate(parse(expr), ctx).result;

type Row = [expr: string, expected: boolean];

describe('evaluate: filter context (bare = task)', () => {
  it.each<Row>([
    ["type == 'ticket'", true],
    ['type = "ticket"', true],
    ["type == 'call'", false],
    ["type != 'call'", true],
    ["type != 'ticket'", false],
    ['priority > 3', true],
    ['priority >= 5', true],
    ['priority > 5', false],
    ['priority < 10', true],
    ['priority <= 4', false],
    ['priority == 5', true],
    ['vip == true', true],
    ['vip == false', false],
    ["customer.tier == 'Gold'", true],
    ["customer.tier == 'Silver'", false],
    ['customer.ids[1] == 20', true],
    ['customer.ids[5] == 20', false],
    ["tags HAS 'urgent'", true],
    ["tags HAS 'other'", false],
    ["title CONTAINS 'Refund'", true],
    ["title CONTAINS 'refund'", true], // CONTAINS ignores case (live)
    ["language IN ['en', 'es']", true],
    ["language NOT IN ['en', 'es']", false],
    ["language NOT IN ['fr']", true],
    ["task.language == 'en'", true], // explicit task. prefix also resolves (unverified in filters)
    ['1==1', true],
    ['1==2', false],
    ['true', true],
    ['vip', true],
    ['missing', false],
  ])('%s -> %s', (expr, expected) => {
    expect(run(expr, taskCtx)).toBe(expected);
  });
});

describe('evaluate: target_workers context (bare = worker)', () => {
  it.each<Row>([
    ["skills HAS 'sales'", true],
    ['skills HAS "billing"', false],
    ["routing.skills HAS 'billing'", true],
    ['(skills HAS "sales") AND (languages HAS "en")', true],
    ['skills HAS "sales" AND languages HAS "fr"', false],
    ['skills HAS "x" OR languages HAS "es"', true],
    ["activity_name == 'Available'", true],
    ["activity_name IN ['Available', 'Busy']", true],
    ["department CONTAINS 'Sales'", true],
    ['level >= 3', true],
    ['score > 2.4', true],
    ['score < 2.5', false],
    ["friendly_name == 'Ann'", true],
    ["sid == 'WK1'", true],
    ['task.required IN worker.languages', true],
    ['task.language IN worker.languages', true],
    ['task.type IN worker.languages', false],
    ['worker.languages HAS task.required', true],
    ['task.priority > worker.level', true],
  ])('%s -> %s', (expr, expected) => {
    expect(run(expr, workerCtx)).toBe(expected);
  });
});

describe('evaluate: strict context (target expressions and skip_if)', () => {
  it.each<Row>([
    ['task.required IN worker.languages', true],
    ['worker.level > 2 AND task.priority == 5', true],
    ["skills HAS 'sales'", false], // bare identifier is NOT resolved here
    ['workers.available == 0', false],
    ['workers.available == 2', true],
    ['workers.unavailable == 0', true],
    ['workers.WA123 < 8', true],
    ['workers.WA123 < 2 OR workers.available < 3', true],
    ['workers.WA999 < 2', false], // unknown activity -> missing
    ['workers.WA999 != 2', true],
    ['workers.available.x == 1', false],
    ['1==1', true],
  ])('%s -> %s', (expr, expected) => {
    expect(run(expr, strictCtx)).toBe(expected);
  });

  it('reports why a bare identifier did not resolve', () => {
    const { trace } = evaluate(parse('skills HAS "x"'), strictCtx);
    const id = trace.children[0];
    expect(id?.value).toBeNull();
    expect(id?.note).toMatch(/prefix with task\. or worker\./);
  });
});

describe('evaluate: semantics', () => {
  it.each<Row>([
    // scalar operators on arrays are false (documented)
    ["skills == 'sales'", false],
    ["skills != 'sales'", false],
    ['skills > 1', false],
    ["skills CONTAINS 'sales'", false],
    ['skills == skills', false],
    ['skills != nope', true],
    ['skills == nope', false],
    // a scalar where a list is expected acts as a one-element list (live; the docs say false)
    ["department HAS 'Sales'", false],
    ["department HAS 'Sales Team'", true],
    ['level HAS 3', true],
    ["friendly_name IN 'Ann'", true],
    ["friendly_name NOT IN 'Ann'", false],
    ["'a' IN department", false],
    ["'a' NOT IN department", true],
    // a missing attribute equals only another missing one; everything else is false (live)
    ["nope == 'x'", false],
    ["nope != 'x'", true],
    ["nope != ''", true],
    ['nope != 5', true],
    ['nope == gone', true],
    ['nope != gone', false],
    ['nope <= gone', false],
    ["'a' NOT IN nope", false],
    ['nope > 1', false],
    ['nope < 1', false],
    ["nope HAS 'x'", false],
    ["nope CONTAINS 'x'", false],
    ["nope IN ['x']", false],
    ["nope NOT IN ['x']", false],
    ["a.b.c.d == 'x'", false],
    ["department.x == 'x'", false],
    ["skills[0].x == 'x'", false],
    ["department[0] == 'S'", false],
    // numeric strings convert; any other type mix is false, even for != (live)
    ["level == '3'", true],
    ["level != '3'", false],
    ["level != '4'", true],
    ['level > "2"', true],
    ['"4" == 4', true],
    ['"10" > "9"', false], // two strings: text order
    ["level != 'abc'", false],
    ['department != 3', false],
    ['true != 1', false],
    ['false < true', false],
    ["level IN ['3']", false], // IN does not convert
    // CONTAINS ignores case and reads numbers as text (live)
    ["department CONTAINS 'SALES'", true],
    ["level CONTAINS '3'", true],
    ['true CONTAINS "true"', false],
    // `>-` is HAS (live)
    ["skills >- 'sales'", true],
    ["department >- 'Sales'", false],
    ['department > 1', false],
    ['vip > 0', false],
    ['vip == 1', false],
    // strings order lexicographically; equality is case-sensitive (live)
    ["friendly_name < 'Bob'", true],
    ["friendly_name == 'ann'", false],
    // HAS compares by strict equality, so no type coercion
    ['skills HAS 1', false],
    // empty array
    ['x IN []', false],
    ['x NOT IN []', false],
  ])('%s -> %s', (expr, expected) => {
    expect(run(expr, workerCtx)).toBe(expected);
  });

  it('IN / NOT IN work against literal arrays containing identifiers', () => {
    expect(run('level IN [1, 3]', workerCtx)).toBe(true);
    expect(run("department IN ['Sales Team', friendly_name]", workerCtx)).toBe(true);
  });

  it('AND/OR precedence is respected at runtime', () => {
    // true OR (false AND false) = true; (true OR false) AND false would be false
    expect(run('level == 3 OR level == 9 AND level == 10', workerCtx)).toBe(true);
    expect(run('(level == 3 OR level == 9) AND level == 10', workerCtx)).toBe(false);
  });

  it('non-boolean bare operands are not true', () => {
    expect(run('level', workerCtx)).toBe(false);
    expect(run('friendly_name AND level == 3', workerCtx)).toBe(false);
  });

  it('treats missing task/worker/workers as empty rather than throwing', () => {
    const empty: EvalContext = { bareScope: 'worker' };
    expect(run("task.a == 'x'", empty)).toBe(false);
    expect(run("worker.a == 'x'", empty)).toBe(false);
    expect(run("a == 'x'", empty)).toBe(false);
    expect(run('workers.available == 0', empty)).toBe(false);
    expect(run("a == 'x'", { bareScope: 'task' })).toBe(false);
  });

  it('does not read prototype properties', () => {
    expect(run("constructor == 'x'", workerCtx)).toBe(false);
    expect(run('toString CONTAINS "x"', workerCtx)).toBe(false);
  });
});

describe('evaluate: trace', () => {
  it('records a value for every node, with resolved paths and children', () => {
    const { result, trace } = evaluate(parse("skills HAS 'sales' AND level > 5"), workerCtx);
    expect(result).toBe(false);
    expect(trace.value).toBe(false);
    expect(trace.node.type).toBe('logical');
    const [left, right] = trace.children;
    expect(left?.value).toBe(true);
    expect(right?.value).toBe(false);
    expect(left?.children[0]).toMatchObject({
      resolvedPath: 'worker.skills',
      value: ['sales', 'support'],
    });
    expect(left?.children[1]).toMatchObject({ value: 'sales', children: [] });
    expect(right?.children[0]?.resolvedPath).toBe('worker.level');
  });

  it('evaluates both sides of AND/OR (no short circuit)', () => {
    const { trace } = evaluate(parse('level == 3 OR skills HAS "x"'), workerCtx);
    expect(trace.value).toBe(true);
    expect(trace.children).toHaveLength(2);
    expect(trace.children[1]?.value).toBe(false);
  });

  it('records array literal values and truthy wrappers', () => {
    const arr = evaluate(parse('level IN [1, 3]'), workerCtx).trace.children[1];
    expect(arr?.value).toEqual([1, 3]);
    expect(arr?.children).toHaveLength(2);
    const truthy = evaluate(parse('vip'), taskCtx).trace;
    expect(truthy.node.type).toBe('truthy');
    expect(truthy.children[0]?.resolvedPath).toBe('task.vip');
  });

  it('prefixes bare paths with indexes correctly', () => {
    const { trace } = evaluate(parse('customer.ids[1] == 20'), taskCtx);
    expect(trace.children[0]?.resolvedPath).toBe('task.customer.ids[1]');
  });
});
