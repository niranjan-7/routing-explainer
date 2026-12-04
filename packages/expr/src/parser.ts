import type { Ast, CompareOp, CompareNode, LogicalNode } from './ast';
import { ParseError } from './errors';
import { tokenize, type Token } from './tokenizer';

/**
 * Recursive-descent parser for TaskRouter expressions.
 *
 * Grammar (keywords are case-insensitive: unverified, the docs show upper case only):
 *
 *   expression := or
 *   or         := and ( "OR" and )*
 *   and        := condition ( "AND" condition )*        -- AND binds tighter than OR (unverified)
 *   condition  := "(" or ")" | operand [ operator operand ]
 *   operator   := "==" | "=" | "!=" | "<" | "<=" | ">" | ">="
 *               | "HAS" | "CONTAINS" | "IN" | "NOT" "IN"
 *   operand    := string | number | "true" | "false" | array | identifier
 *   array      := "[" [ operand ( "," operand )* ] "]"
 *   identifier := name ( "." name | "[" integer "]" )*
 *
 * Source: https://www.twilio.com/docs/taskrouter/expression-syntax
 * A prefix `NOT` is not documented and is rejected rather than guessed at.
 */
const RESERVED = new Set(['AND', 'OR', 'NOT', 'IN', 'HAS', 'CONTAINS']);
const SYMBOL_OPS = new Set(['==', '!=', '<', '<=', '>', '>=']);

export function parse(expr: string): Ast {
  return new Parser(expr).parseExpression();
}

class Parser {
  private readonly tokens: Token[];
  private pos = 0;

  constructor(private readonly src: string) {
    this.tokens = tokenize(src);
  }

  parseExpression(): Ast {
    if (this.peek().type === 'eof') {
      throw new ParseError('Empty expression', 0, this.src);
    }
    const node = this.parseOr();
    const t = this.peek();
    if (t.type !== 'eof') throw this.unexpected(t);
    return node;
  }

  private parseOr(): Ast {
    let left = this.parseAnd();
    while (this.isKeyword('OR')) {
      this.pos++;
      left = this.logical('OR', left, this.parseAnd());
    }
    return left;
  }

  private parseAnd(): Ast {
    let left = this.parseCondition();
    while (this.isKeyword('AND')) {
      this.pos++;
      left = this.logical('AND', left, this.parseCondition());
    }
    return left;
  }

  private logical(op: 'AND' | 'OR', left: Ast, right: Ast): LogicalNode {
    return {
      type: 'logical',
      op,
      left,
      right,
      start: left.start,
      end: right.end,
      text: this.src.slice(left.start, right.end),
    };
  }

  private parseCondition(): Ast {
    if (this.peek().type === 'lparen') {
      this.pos++;
      const inner = this.parseOr();
      const close = this.peek();
      if (close.type !== 'rparen') {
        throw new ParseError("Expected ')'", close.start, this.src);
      }
      this.pos++;
      return inner;
    }

    const left = this.parseOperand();
    const op = this.tryOperator();
    if (op === null) {
      return {
        type: 'truthy',
        operand: left,
        start: left.start,
        end: left.end,
        text: left.text,
      };
    }
    const right = this.parseOperand();
    const node: CompareNode = {
      type: 'compare',
      op,
      left,
      right,
      start: left.start,
      end: right.end,
      text: this.src.slice(left.start, right.end),
    };
    return node;
  }

  private tryOperator(): CompareOp | null {
    const t = this.peek();
    if (t.type === 'op' && SYMBOL_OPS.has(t.text)) {
      this.pos++;
      return t.text as CompareOp;
    }
    if (t.type !== 'word') return null;
    const kw = t.text.toUpperCase();
    if (kw === 'HAS' || kw === 'CONTAINS' || kw === 'IN') {
      this.pos++;
      return kw;
    }
    if (kw === 'NOT') {
      const next = this.tokens[this.pos + 1];
      if (next && next.type === 'word' && next.text.toUpperCase() === 'IN') {
        this.pos += 2;
        return 'NOT IN';
      }
      throw new ParseError(
        "'NOT' is only supported as 'NOT IN' (a prefix NOT is not documented by TaskRouter)",
        t.start,
        this.src,
      );
    }
    return null;
  }

  private parseOperand(): Ast {
    const t = this.peek();
    switch (t.type) {
      case 'string':
      case 'number':
        this.pos++;
        return {
          type: 'literal',
          value: t.value as string | number,
          start: t.start,
          end: t.end,
          text: t.text,
        };
      case 'lbracket':
        return this.parseArray();
      case 'word': {
        const kw = t.text.toUpperCase();
        if (RESERVED.has(kw)) throw this.unexpected(t);
        if (kw === 'TRUE' || kw === 'FALSE') {
          this.pos++;
          return {
            type: 'literal',
            value: kw === 'TRUE',
            start: t.start,
            end: t.end,
            text: t.text,
          };
        }
        return this.parseIdentifier();
      }
      default:
        throw this.unexpected(t);
    }
  }

  private parseArray(): Ast {
    const open = this.next();
    const elements: Ast[] = [];
    if (this.peek().type !== 'rbracket') {
      elements.push(this.parseOperand());
      while (this.peek().type === 'comma') {
        this.pos++;
        elements.push(this.parseOperand());
      }
    }
    const close = this.peek();
    if (close.type !== 'rbracket') {
      throw new ParseError("Expected ']'", close.start, this.src);
    }
    this.pos++;
    return {
      type: 'array',
      elements,
      start: open.start,
      end: close.end,
      text: this.src.slice(open.start, close.end),
    };
  }

  private parseIdentifier(): Ast {
    const first = this.next();
    const path: (string | number)[] = [first.text];
    let end = first.end;
    for (;;) {
      const t = this.peek();
      if (t.type === 'dot') {
        this.pos++;
        const name = this.peek();
        if (name.type !== 'word') {
          throw new ParseError("Expected a name after '.'", name.start, this.src);
        }
        this.pos++;
        path.push(name.text);
        end = name.end;
      } else if (t.type === 'lbracket') {
        this.pos++;
        const idx = this.peek();
        if (idx.type !== 'number' || !/^\d+$/.test(idx.text)) {
          throw new ParseError('Expected a non-negative integer array index', idx.start, this.src);
        }
        this.pos++;
        const close = this.peek();
        if (close.type !== 'rbracket') {
          throw new ParseError("Expected ']'", close.start, this.src);
        }
        this.pos++;
        path.push(Number(idx.text));
        end = close.end;
      } else {
        break;
      }
    }
    return {
      type: 'identifier',
      path,
      start: first.start,
      end,
      text: this.src.slice(first.start, end),
    };
  }

  private peek(): Token {
    return this.tokens[this.pos] as Token;
  }

  private next(): Token {
    const t = this.peek();
    this.pos++;
    return t;
  }

  private isKeyword(kw: string): boolean {
    const t = this.peek();
    return t.type === 'word' && t.text.toUpperCase() === kw;
  }

  private unexpected(t: Token): ParseError {
    const what = t.type === 'eof' ? 'end of expression' : `'${t.text}'`;
    return new ParseError(`Unexpected ${what}`, t.start, this.src);
  }
}
