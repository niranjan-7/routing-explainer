import type { Ast, CompareOp, IdentifierNode, Scalar, Value } from './ast';

/**
 * How bare identifiers (no `task.` / `worker.` / `workers.` prefix) resolve:
 * - `task`   : Workflow filter expressions (docs examples use bare task attributes).
 * - `worker` : TaskQueue `target_workers` (docs examples use bare worker attributes).
 * - `strict` : Workflow target expressions and `skip_if`. The docs say attributes in target
 *              expressions MUST be prefixed `task.` or `worker.`, so a bare identifier is
 *              reported as unresolvable (null, with a note) instead of guessed.
 * Source: https://www.twilio.com/docs/taskrouter/expression-syntax
 */
export type BareScope = 'task' | 'worker' | 'strict';

export interface EvalContext {
  bareScope: BareScope;
  /** Task attributes (the task's parsed attributes JSON). */
  task?: Record<string, Value>;
  /**
   * Worker attributes merged with the built-in fields TaskRouter exposes
   * (`sid`, `friendly_name`, `activity_sid`, `activity_name`).
   */
  worker?: Record<string, Value>;
  /**
   * `skip_if` variables: `available`, `unavailable`, and activity SIDs (`WAxx`) mapped to the
   * number of workers in the step's queue. Source: https://www.twilio.com/docs/taskrouter/worker-presence
   */
  workers?: Record<string, number>;
}

export interface TraceNode {
  node: Ast;
  /** Boolean for comparison/logical nodes; the resolved value for operands. */
  value: Value;
  children: TraceNode[];
  /** For identifiers: the fully-qualified path actually read, e.g. `worker.skills`. */
  resolvedPath?: string;
  /** Why an identifier could not be resolved, if applicable. */
  note?: string;
}

export interface EvalResult {
  result: boolean;
  trace: TraceNode;
}

export function evaluate(ast: Ast, ctx: EvalContext): EvalResult {
  const trace = ev(ast, ctx);
  return { result: trace.value === true, trace };
}

function ev(node: Ast, ctx: EvalContext): TraceNode {
  switch (node.type) {
    case 'literal':
      return { node, value: node.value, children: [] };
    case 'array': {
      const children = node.elements.map((e) => ev(e, ctx));
      return { node, value: children.map((c) => c.value), children };
    }
    case 'identifier':
      return { node, children: [], ...resolveIdentifier(node, ctx) };
    case 'truthy': {
      const child = ev(node.operand, ctx);
      return { node, value: child.value === true, children: [child] };
    }
    case 'logical': {
      // Both sides are always evaluated (no short-circuit) so the trace is complete.
      const left = ev(node.left, ctx);
      const right = ev(node.right, ctx);
      const value =
        node.op === 'AND'
          ? left.value === true && right.value === true
          : left.value === true || right.value === true;
      return { node, value, children: [left, right] };
    }
    case 'compare': {
      const left = ev(node.left, ctx);
      const right = ev(node.right, ctx);
      return { node, value: compare(node.op, left.value, right.value), children: [left, right] };
    }
  }
}

function isScalar(v: Value): v is Scalar {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
}

/**
 * Comparison semantics. Documented: scalar operators on arrays are false, array operators on
 * scalars are false, a missing key resolves to NULL. Everything else here is UNVERIFIED and is
 * what the M4 verify endpoint must confirm: any comparison involving NULL is false (including
 * `!=` and `NOT IN`), string equality is case-sensitive, `==` across types is false while
 * `!=` across types is true, ordering is only defined for number/number and string/string.
 */
function compare(op: CompareOp, l: Value, r: Value): boolean {
  switch (op) {
    case '==':
      return isScalar(l) && isScalar(r) && l === r;
    case '!=':
      return isScalar(l) && isScalar(r) && l !== r;
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const comparable =
        (typeof l === 'number' && typeof r === 'number') ||
        (typeof l === 'string' && typeof r === 'string');
      if (!comparable) return false;
      if (op === '<') return l < r;
      if (op === '<=') return l <= r;
      if (op === '>') return l > r;
      return l >= r;
    }
    case 'HAS':
      return Array.isArray(l) && isScalar(r) && l.includes(r);
    case 'CONTAINS':
      return typeof l === 'string' && typeof r === 'string' && l.includes(r);
    case 'IN':
      return isScalar(l) && Array.isArray(r) && r.includes(l);
    case 'NOT IN':
      return isScalar(l) && Array.isArray(r) && !r.includes(l);
  }
}

function formatPath(path: (string | number)[]): string {
  return path.reduce<string>(
    (acc, seg) => (typeof seg === 'number' ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : seg),
    '',
  );
}

function walk(root: Value, path: (string | number)[]): Value {
  let cur: Value = root;
  for (const seg of path) {
    if (cur === null) return null;
    if (typeof seg === 'number') {
      if (!Array.isArray(cur)) return null;
      cur = cur[seg] ?? null;
    } else {
      if (typeof cur !== 'object' || Array.isArray(cur)) return null;
      cur = Object.prototype.hasOwnProperty.call(cur, seg) ? (cur[seg] ?? null) : null;
    }
  }
  return cur;
}

function resolveIdentifier(
  node: IdentifierNode,
  ctx: EvalContext,
): Pick<TraceNode, 'value' | 'resolvedPath' | 'note'> {
  const [head, ...rest] = node.path;

  if (head === 'task') {
    return { value: walk(ctx.task ?? null, rest), resolvedPath: formatPath(node.path) };
  }
  if (head === 'worker') {
    return { value: walk(ctx.worker ?? null, rest), resolvedPath: formatPath(node.path) };
  }
  if (head === 'workers') {
    const key = rest[0];
    const count = typeof key === 'string' && rest.length === 1 ? ctx.workers?.[key] : undefined;
    return { value: count ?? null, resolvedPath: formatPath(node.path) };
  }

  switch (ctx.bareScope) {
    case 'task':
      return {
        value: walk(ctx.task ?? null, node.path),
        resolvedPath: `task.${formatPath(node.path)}`,
      };
    case 'worker':
      return {
        value: walk(ctx.worker ?? null, node.path),
        resolvedPath: `worker.${formatPath(node.path)}`,
      };
    case 'strict':
      return {
        value: null,
        resolvedPath: formatPath(node.path),
        note: 'bare identifiers are not allowed here: prefix with task. or worker.',
      };
  }
}
