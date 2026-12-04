import type { Ast, IdentifierNode } from './ast';

/** Thrown when an AST cannot be written back as expression text (e.g. a string with both quote kinds). */
export class RenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RenderError';
  }
}

export interface RenderOptions {
  /**
   * Replaces how an identifier is written, e.g. to substitute task attribute values with
   * literals. Return `undefined` to render the identifier unchanged. May throw RenderError.
   */
  identifier?: (node: IdentifierNode) => string | undefined;
}

/**
 * Writes an AST back out as expression text that `parse` accepts. Used to build the expressions
 * sent to TaskRouter's Workers filter, which has no `task.` context, so task values must be
 * inlined (see serverless/src/verify.ts). Strings use double quotes when possible; the grammar has
 * no escape sequences (unverified, see README), so a string holding both quote kinds can't be written.
 */
export function render(ast: Ast, opts: RenderOptions = {}): string {
  switch (ast.type) {
    case 'literal': {
      const v = ast.value;
      if (typeof v === 'boolean') return String(v);
      if (typeof v === 'number') {
        const text = String(v);
        if (!Number.isFinite(v) || /e/i.test(text))
          throw new RenderError(`Cannot write number ${text}`);
        return text;
      }
      return quote(v);
    }
    case 'identifier':
      return opts.identifier?.(ast) ?? path(ast);
    case 'array':
      return `[${ast.elements.map((e) => render(e, opts)).join(', ')}]`;
    case 'truthy':
      return render(ast.operand, opts);
    case 'compare':
      return `${render(ast.left, opts)} ${ast.op} ${render(ast.right, opts)}`;
    case 'logical': {
      const side = (child: Ast): string =>
        child.type === 'logical' && child.op !== ast.op
          ? `(${render(child, opts)})`
          : render(child, opts);
      return `${side(ast.left)} ${ast.op} ${side(ast.right)}`;
    }
  }
}

function path(id: IdentifierNode): string {
  return id.path.reduce<string>(
    (acc, seg) => (typeof seg === 'number' ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : seg),
    '',
  );
}

function quote(s: string): string {
  if (!s.includes('"')) return `"${s}"`;
  if (!s.includes("'")) return `'${s}'`;
  throw new RenderError('Cannot write a string containing both quote characters');
}
