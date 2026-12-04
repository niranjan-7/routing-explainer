import { evaluate, explainFailure, parse, type EvalContext } from '../src';
import { strictCtx, workerCtx } from './fixtures';

const explain = (expr: string, ctx: EvalContext = workerCtx) =>
  explainFailure(evaluate(parse(expr), ctx).trace);

describe('explainFailure', () => {
  it('returns [] when the expression is true', () => {
    expect(explain("skills HAS 'sales'")).toEqual([]);
    expect(explain("skills HAS 'x' OR level == 3")).toEqual([]);
  });

  it('shows the failing clause with the actual value (SPEC example)', () => {
    expect(explain('skills HAS "billing"')).toEqual([
      'skills HAS "billing" (worker.skills = ["sales","support"])',
    ]);
  });

  it('reports a missing attribute', () => {
    expect(explain("nope == 'x'")).toEqual(["nope == 'x' (worker.nope = (missing))"]);
  });

  it('A AND (B OR C) with A true and B, C false returns B and C', () => {
    expect(explain('level == 3 AND (languages HAS "fr" OR skills HAS "billing")')).toEqual([
      'languages HAS "fr" (worker.languages = ["en","es"])',
      'skills HAS "billing" (worker.skills = ["sales","support"])',
    ]);
  });

  it('AND returns only the false operands', () => {
    expect(explain('level == 3 AND skills HAS "x" AND level > 9')).toEqual([
      'skills HAS "x" (worker.skills = ["sales","support"])',
      'level > 9 (worker.level = 3)',
    ]);
  });

  it('OR returns every operand', () => {
    expect(explain('level > 9 OR level < 1')).toEqual([
      'level > 9 (worker.level = 3)',
      'level < 1 (worker.level = 3)',
    ]);
  });

  it('shows values for identifiers on both sides', () => {
    expect(explain('task.type IN worker.languages')).toEqual([
      'task.type IN worker.languages (task.type = "ticket"; worker.languages = ["en","es"])',
    ]);
  });

  it('explains comparisons without identifiers using just the source text', () => {
    expect(explain('1==2')).toEqual(['1==2']);
  });

  it('explains a false bare operand', () => {
    expect(explain('level')).toEqual(['level (worker.level = 3)']);
  });

  it('includes the reason for unresolved bare identifiers in strict contexts', () => {
    const [line] = explain('skills HAS "x"', strictCtx);
    expect(line).toContain('skills = (missing)');
    expect(line).toContain('prefix with task. or worker.');
  });

  it('explains skip_if variables', () => {
    expect(explain('workers.available == 0', strictCtx)).toEqual([
      'workers.available == 0 (workers.available = 2)',
    ]);
  });

  it('includes identifiers nested in array literals', () => {
    expect(explain('level IN [friendly_name, 9]')).toEqual([
      'level IN [friendly_name, 9] (worker.level = 3; worker.friendly_name = "Ann")',
    ]);
  });

  it('can be handed a bare operand trace directly', () => {
    const { trace } = evaluate(parse('level IN [1]'), workerCtx);
    const operand = trace.children[0];
    expect(operand && explainFailure(operand)).toEqual(['level (worker.level = 3)']);
  });
});
