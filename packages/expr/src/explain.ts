import type { Value } from './ast';
import type { TraceNode } from './evaluate';

/**
 * Returns the smallest failing clauses (leaf comparisons) that made the expression false, each
 * with the actual values it saw, e.g. `skills HAS "billing" (worker.skills = ["sales"])`.
 *
 * - AND that is false: explained by each of its false operands.
 * - OR that is false: explained by all of its operands (every branch failed).
 * - Returns [] when the expression is true.
 */
export function explainFailure(trace: TraceNode): string[] {
  if (trace.value === true) return [];
  return failing(trace);
}

function failing(t: TraceNode): string[] {
  switch (t.node.type) {
    case 'logical':
      // Every false child contributes: for AND those are the culprits, for OR all children are false.
      return t.children.filter((c) => c.value !== true).flatMap(failing);
    case 'compare':
    case 'truthy':
      return [describe(t)];
    default:
      // A bare operand can only be reached as a child of compare/truthy; describe defensively.
      return [describe(t)];
  }
}

function describe(t: TraceNode): string {
  const operands = t.node.type === 'compare' || t.node.type === 'truthy' ? t.children : [t];
  const facts = operands
    .flatMap(identifiersIn)
    .map(
      (id) =>
        `${id.resolvedPath ?? id.node.text} = ${show(id.value)}${id.note ? ` [${id.note}]` : ''}`,
    );
  return facts.length > 0 ? `${t.node.text} (${facts.join('; ')})` : t.node.text;
}

function identifiersIn(t: TraceNode): TraceNode[] {
  if (t.node.type === 'identifier') return [t];
  return t.children.flatMap(identifiersIn);
}

function show(v: Value): string {
  return v === null ? '(missing)' : JSON.stringify(v);
}
