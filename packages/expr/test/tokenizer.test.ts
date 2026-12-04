import { ParseError, tokenize } from '../src';

const types = (s: string) => tokenize(s).map((t) => t.type);

describe('tokenize', () => {
  it('ends with an eof token and records positions', () => {
    const toks = tokenize('a == 1');
    expect(toks.map((t) => [t.type, t.start, t.end])).toEqual([
      ['word', 0, 1],
      ['op', 2, 4],
      ['number', 5, 6],
      ['eof', 6, 6],
    ]);
  });

  it.each([
    ['==', '=='],
    ['!=', '!='],
    ['<=', '<='],
    ['>=', '>='],
    ['<', '<'],
    ['>', '>'],
    ['=', '=='], // single = normalised to == (unverified alias)
  ])('tokenizes operator %s', (src, normalised) => {
    const op = tokenize(`a ${src} 1`)[1];
    expect(op?.type).toBe('op');
    expect(op?.text).toBe(normalised);
  });

  it('decodes single- and double-quoted strings without escape processing', () => {
    expect(tokenize(`'it"s'`)[0]?.value).toBe('it"s');
    expect(tokenize(`"it's"`)[0]?.value).toBe("it's");
    expect(tokenize(`'a\\b'`)[0]?.value).toBe('a\\b');
    expect(tokenize(`''`)[0]?.value).toBe('');
  });

  it.each([
    ['42', 42],
    ['-7', -7],
    ['3.14', 3.14],
    ['0', 0],
  ])('tokenizes number %s', (src, value) => {
    expect(tokenize(src)[0]).toMatchObject({ type: 'number', value });
  });

  it('tokenizes punctuation', () => {
    expect(types('( ) [ ] , .')).toEqual([
      'lparen',
      'rparen',
      'lbracket',
      'rbracket',
      'comma',
      'dot',
      'eof',
    ]);
  });

  it('skips arbitrary whitespace', () => {
    expect(types(' \t\n a \r\n')).toEqual(['word', 'eof']);
  });

  it.each([
    ["'abc", 0, 'Unterminated string'],
    ['a == "x', 5, 'Unterminated string'],
    ['12abc', 0, 'Invalid number'],
    ['a - b', 2, "Unexpected character '-'"],
    ['a-b', 1, "Unexpected character '-'"],
    ['a ! b', 2, "Unexpected character '!'"],
    ['a @ b', 2, "Unexpected character '@'"],
  ])('rejects %s', (src, position, message) => {
    let err: unknown;
    try {
      tokenize(src);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ParseError);
    expect((err as ParseError).position).toBe(position);
    expect((err as ParseError).message).toContain(message);
    expect((err as ParseError).expression).toBe(src);
  });
});
