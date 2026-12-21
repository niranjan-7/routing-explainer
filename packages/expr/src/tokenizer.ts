import { ParseError } from './errors';

export type TokenType =
  | 'word'
  | 'string'
  | 'number'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'lbracket'
  | 'rbracket'
  | 'comma'
  | 'dot'
  | 'eof';

export interface Token {
  type: TokenType;
  /** Raw source text of the token. */
  text: string;
  /** Decoded value for string and number tokens. */
  value?: string | number;
  start: number;
  end: number;
}

const WORD_START = /[A-Za-z_]/;
const WORD_PART = /[A-Za-z0-9_]/;
const DIGIT = /[0-9]/;

const SINGLE: Record<string, TokenType> = {
  '(': 'lparen',
  ')': 'rparen',
  '[': 'lbracket',
  ']': 'rbracket',
  ',': 'comma',
  '.': 'dot',
};

/**
 * Splits an expression into tokens. Keywords are returned as `word` tokens; the parser
 * recognises them case-insensitively.
 *
 * Source: https://www.twilio.com/docs/taskrouter/expression-syntax
 * - Both quote styles are documented; escape sequences are NOT documented, so none are
 *   supported (unverified): a string runs to the next matching quote.
 * - Hyphens are documented as unsupported in expressions, so `-` is only accepted as the
 *   sign of a numeric literal.
 * - Single `=` is not in the docs but is accepted as an alias for `==` (SPEC 5.1; confirmed live).
 */
export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src.charAt(i);
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const start = i;

    if (ch === "'" || ch === '"') {
      const close = src.indexOf(ch, i + 1);
      if (close === -1) throw new ParseError('Unterminated string literal', start, src);
      tokens.push({
        type: 'string',
        text: src.slice(start, close + 1),
        value: src.slice(i + 1, close),
        start,
        end: close + 1,
      });
      i = close + 1;
      continue;
    }

    if (DIGIT.test(ch) || (ch === '-' && DIGIT.test(src.charAt(i + 1)))) {
      i++;
      while (DIGIT.test(src.charAt(i))) i++;
      if (src.charAt(i) === '.' && DIGIT.test(src.charAt(i + 1))) {
        i++;
        while (DIGIT.test(src.charAt(i))) i++;
      }
      if (WORD_START.test(src.charAt(i))) {
        throw new ParseError('Invalid number literal', start, src);
      }
      const text = src.slice(start, i);
      tokens.push({ type: 'number', text, value: Number(text), start, end: i });
      continue;
    }

    if (WORD_START.test(ch)) {
      i++;
      while (i < src.length && WORD_PART.test(src.charAt(i))) i++;
      tokens.push({ type: 'word', text: src.slice(start, i), start, end: i });
      continue;
    }

    const two = src.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=') {
      tokens.push({ type: 'op', text: two, start, end: i + 2 });
      i += 2;
      continue;
    }
    if (two === '>-') {
      // The TaskQueue docs list it as "contains"; live TaskRouter treats it as HAS (2026-12-21).
      // Its documented twin `<-` did not behave as documented (it acted like `<`), so we reject it.
      tokens.push({ type: 'word', text: 'HAS', start, end: i + 2 });
      i += 2;
      continue;
    }
    if (ch === '<' || ch === '>') {
      tokens.push({ type: 'op', text: ch, start, end: i + 1 });
      i++;
      continue;
    }
    if (ch === '=') {
      tokens.push({ type: 'op', text: '==', start, end: i + 1 });
      i++;
      continue;
    }

    const single = SINGLE[ch];
    if (single) {
      tokens.push({ type: single, text: ch, start, end: i + 1 });
      i++;
      continue;
    }

    throw new ParseError(`Unexpected character '${ch}'`, start, src);
  }
  tokens.push({ type: 'eof', text: '', start: src.length, end: src.length });
  return tokens;
}
