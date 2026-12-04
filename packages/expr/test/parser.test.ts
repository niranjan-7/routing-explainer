import { parse, ParseError, type Ast } from '../src';

/** Compact S-expression of the AST so tests can assert shape and precedence. */
function show(n: Ast): string {
  switch (n.type) {
    case 'logical':
      return `(${n.op} ${show(n.left)} ${show(n.right)})`;
    case 'compare':
      return `(${n.op} ${show(n.left)} ${show(n.right)})`;
    case 'truthy':
      return `(TRUE? ${show(n.operand)})`;
    case 'identifier':
      return n.path.map((s) => (typeof s === 'number' ? `[${s}]` : s)).join('.');
    case 'literal':
      return JSON.stringify(n.value);
    case 'array':
      return `[${n.elements.map(show).join(',')}]`;
  }
}

describe('parse: structure', () => {
  it.each([
    ['a == 1', '(== a 1)'],
    ['a = 1', '(== a 1)'],
    ['a != "x"', '(!= a "x")'],
    ['a > 1', '(> a 1)'],
    ['a >= 1', '(>= a 1)'],
    ['a < 1', '(< a 1)'],
    ['a <= 1', '(<= a 1)'],
    ['skills HAS "x"', '(HAS skills "x")'],
    ["name CONTAINS 'x'", '(CONTAINS name "x")'],
    ['lang IN ["en","es"]', '(IN lang ["en","es"])'],
    ['lang NOT IN ["en"]', '(NOT IN lang ["en"])'],
    ['lang not in ["en"]', '(NOT IN lang ["en"])'],
    ['skills has "x" and level > 1', '(AND (HAS skills "x") (> level 1))'],
    ['a == 1 or b == 2', '(OR (== a 1) (== b 2))'],
    ['1==1', '(== 1 1)'],
    ['true', '(TRUE? true)'],
    ['FALSE', '(TRUE? false)'],
    ['a == true', '(== a true)'],
    ['a == []', '(== a [])'],
    ['x IN [1, 2.5, -3]', '(IN x [1,2.5,-3])'],
    ['task.language IN worker.languages', '(IN task.language worker.languages)'],
    ['task.required_language == worker.agent_id', '(== task.required_language worker.agent_id)'],
    ['x IN [task.a, "b"]', '(IN x [task.a,"b"])'],
  ])('%s', (src, expected) => {
    expect(show(parse(src))).toBe(expected);
  });

  it('AND binds tighter than OR', () => {
    expect(show(parse('a == 1 OR b == 2 AND c == 3'))).toBe(
      '(OR (== a 1) (AND (== b 2) (== c 3)))',
    );
    expect(show(parse('a == 1 AND b == 2 OR c == 3'))).toBe(
      '(OR (AND (== a 1) (== b 2)) (== c 3))',
    );
  });

  it('parentheses override precedence', () => {
    expect(show(parse('(a == 1 OR b == 2) AND c == 3'))).toBe(
      '(AND (OR (== a 1) (== b 2)) (== c 3))',
    );
    expect(show(parse('((a == 1))'))).toBe('(== a 1)');
  });

  it('is left-associative', () => {
    expect(show(parse('a == 1 AND b == 2 AND c == 3'))).toBe(
      '(AND (AND (== a 1) (== b 2)) (== c 3))',
    );
    expect(show(parse('a == 1 OR b == 2 OR c == 3'))).toBe('(OR (OR (== a 1) (== b 2)) (== c 3))');
  });

  it('parses dot paths and array indexes', () => {
    expect(show(parse('a.b.c == 1'))).toBe('(== a.b.c 1)');
    expect(show(parse('a[2] == 1'))).toBe('(== a.[2] 1)');
    expect(show(parse('a.b[0].c == 1'))).toBe('(== a.b.[0].c 1)');
    expect(show(parse('a[0][1] == 1'))).toBe('(== a.[0].[1] 1)');
  });

  it('allows keywords as path segments after a dot', () => {
    expect(show(parse('worker.in == 1'))).toBe('(== worker.in 1)');
  });

  it('records source text and offsets', () => {
    const ast = parse('  skills HAS "x"  AND  level > 1 ');
    expect(ast.type).toBe('logical');
    if (ast.type !== 'logical') return;
    expect(ast.left.text).toBe('skills HAS "x"');
    expect(ast.left.start).toBe(2);
    expect(ast.right.text).toBe('level > 1');
    expect(ast.text).toBe('skills HAS "x"  AND  level > 1');
  });
});

describe('parse: errors', () => {
  it.each([
    ['', 0, 'Empty expression'],
    ['   ', 0, 'Empty expression'],
    ['a ==', 4, 'Unexpected end of expression'],
    ['== 1', 0, "Unexpected '=='"],
    ['a == 1 b', 7, "Unexpected 'b'"],
    ['a == 1 AND', 10, 'Unexpected end of expression'],
    ['AND a == 1', 0, "Unexpected 'AND'"],
    ['(a == 1', 7, "Expected ')'"],
    ['a == 1)', 6, "Unexpected ')'"],
    ['a IN [1, 2', 10, "Expected ']'"],
    ['a IN [1,, 2]', 8, "Unexpected ','"],
    ['a[x] == 1', 2, 'non-negative integer'],
    ['a[-1] == 1', 2, 'non-negative integer'],
    ['a[1.5] == 1', 2, 'non-negative integer'],
    ['a[1 == 1', 4, "Expected ']'"],
    ['a. == 1', 3, "Expected a name after '.'"],
    ['NOT a == 1', 0, "Unexpected 'NOT'"],
    ['a NOT == 1', 2, "only supported as 'NOT IN'"],
    ['a == IN', 5, "Unexpected 'IN'"],
    ['a == == 1', 5, "Unexpected '=='"],
    ["a == 'x", 5, 'Unterminated string'],
    ['a-b == 1', 1, "Unexpected character '-'"],
  ])('rejects %j', (src, position, message) => {
    let err: unknown;
    try {
      parse(src);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ParseError);
    expect((err as ParseError).position).toBe(position);
    expect((err as ParseError).message).toContain(message);
  });
});
