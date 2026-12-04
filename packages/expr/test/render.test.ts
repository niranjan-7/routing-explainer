import { parse, render, RenderError } from '../src';

describe('render', () => {
  it.each([
    ['a == 1', 'a == 1'],
    ["a = 'x'", 'a == "x"'],
    ['skills has "x"', 'skills HAS "x"'],
    ['lang not in ["en", \'es\']', 'lang NOT IN ["en", "es"]'],
    ['a.b[2].c >= -3.5', 'a.b[2].c >= -3.5'],
    ['x IN []', 'x IN []'],
    ['true', 'true'],
    ['a == 1 AND b == 2 AND c == 3', 'a == 1 AND b == 2 AND c == 3'],
    ['a == 1 OR b == 2 AND c == 3', 'a == 1 OR (b == 2 AND c == 3)'],
    ['(a == 1 OR b == 2) AND c == 3', '(a == 1 OR b == 2) AND c == 3'],
    ['a == 1 AND (b == 2 OR c == 3)', 'a == 1 AND (b == 2 OR c == 3)'],
    ['a == \'say "hi"\'', 'a == \'say "hi"\''],
  ])('%s -> %s', (src, out) => {
    expect(render(parse(src))).toBe(out);
  });

  it.each([
    'a == 1 OR b == 2 AND c == 3',
    '(a == 1 OR b == 2) AND (c == 3 OR d != 4)',
    'x IN [1, 2.5, "a"] AND NOT_A_KEYWORD HAS "y"',
    'task.a IN worker.b[0].c',
  ])('round-trips structurally: %s', (src) => {
    const once = render(parse(src));
    expect(render(parse(once))).toBe(once);
  });

  it('lets a hook replace identifiers (inlining values)', () => {
    const out = render(parse('task.lang IN worker.languages AND worker.level >= task.min'), {
      identifier: (id) => {
        if (id.path[0] === 'task') return id.path[1] === 'lang' ? '"es"' : '2';
        if (id.path[0] === 'worker') return id.path.slice(1).join('.');
        return undefined;
      },
    });
    expect(out).toBe('"es" IN languages AND level >= 2');
  });

  it('leaves identifiers alone when the hook returns undefined', () => {
    expect(render(parse('a == 1'), { identifier: () => undefined })).toBe('a == 1');
  });

  it('propagates errors thrown by the hook', () => {
    expect(() =>
      render(parse('a == 1'), {
        identifier: () => {
          throw new RenderError('nope');
        },
      }),
    ).toThrow(RenderError);
  });

  it('refuses strings that contain both quote kinds', () => {
    expect(() => render({ type: 'literal', value: `a'b"c`, start: 0, end: 0, text: '' })).toThrow(
      /both quote characters/,
    );
  });

  it('refuses numbers it cannot write plainly', () => {
    const lit = (value: number) => ({
      type: 'literal' as const,
      value,
      start: 0,
      end: 0,
      text: '',
    });
    expect(() => render(lit(1e21))).toThrow(RenderError);
    expect(() => render(lit(Infinity))).toThrow(RenderError);
  });
});
