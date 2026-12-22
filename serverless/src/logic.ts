import {
  compare,
  type Ast,
  type CompareOp,
  type Scalar,
  type Value,
} from '@routing-explainer/expr';

/**
 * Small, SOUND reasoning about expressions for the linter: when it says "impossible" or "implied"
 * that holds for every possible task and worker. When it can't tell, it says nothing (false), so
 * it misses some problems but never invents one. test/logic.test.ts checks that with random values.
 */

export type BareScope = 'task' | 'worker' | 'strict';

/** One comparison. `key` is the attribute path; opaque atoms are compared by their text only. */
type Atom =
  | { kind: 'const'; value: boolean }
  | { kind: 'cmp'; key: string; op: CompareOp; literal: Scalar; flipped: boolean }
  | { kind: 'in'; key: string; op: 'IN' | 'NOT IN'; list: Scalar[] }
  | { kind: 'opaque'; text: string };

type CmpAtom = Extract<Atom, { kind: 'cmp' | 'in' }>;
/** Atoms that all hold at the same time. */
export type Conjunction = Atom[];

const MAX_CONJUNCTIONS = 64;

function keyOf(path: (string | number)[], bare: BareScope): string {
  const head = path[0];
  const scoped = head === 'task' || head === 'worker' || head === 'workers' || bare === 'strict';
  return JSON.stringify(scoped ? path : [bare, ...path]);
}

function atomOf(ast: Ast, bare: BareScope): Atom {
  if (ast.type === 'truthy') {
    if (ast.operand.type === 'literal') return { kind: 'const', value: ast.operand.value === true };
    if (ast.operand.type === 'identifier') {
      const key = keyOf(ast.operand.path, bare);
      return { kind: 'cmp', key, op: '==', literal: true, flipped: false };
    }
  }
  if (ast.type === 'compare') {
    const { left, right, op } = ast;
    const l = literalOf(left);
    const r = literalOf(right);
    if (l !== undefined && r !== undefined) return { kind: 'const', value: compare(op, l, r) };
    if (left.type === 'identifier' && r !== undefined) {
      const key = keyOf(left.path, bare);
      if (Array.isArray(r)) {
        const list = r.filter((x): x is Scalar => x !== null && typeof x !== 'object');
        if (op === 'IN' || op === 'NOT IN') return { kind: 'in', key, op, list };
      } else {
        return { kind: 'cmp', key, op, literal: r as Scalar, flipped: false };
      }
    }
    if (right.type === 'identifier' && l !== undefined && !Array.isArray(l)) {
      const key = keyOf(right.path, bare);
      return { kind: 'cmp', key, op, literal: l as Scalar, flipped: true };
    }
  }
  return { kind: 'opaque', text: `${bare}:${textOf(ast)}` };
}

const textOf = (ast: Ast): string =>
  ast.type === 'compare' ? `${ast.left.text} ${ast.op} ${ast.right.text}` : ast.text;

function literalOf(ast: Ast): Value | undefined {
  if (ast.type === 'literal') return ast.value;
  if (ast.type !== 'array') return undefined;
  const items = ast.elements.map(literalOf);
  return items.some((i) => i === undefined) ? undefined : (items as Value[]);
}

/** The expression as "any of these conjunctions", or null if that would get too large. */
export function conjunctions(ast: Ast, bare: BareScope): Conjunction[] | null {
  if (ast.type !== 'logical') {
    const atom = atomOf(ast, bare);
    if (atom.kind === 'const') return atom.value ? [[]] : [];
    return [[atom]];
  }
  const left = conjunctions(ast.left, bare);
  const right = conjunctions(ast.right, bare);
  if (!left || !right) return null;
  return ast.op === 'AND' ? both(left, right) : capped([...left, ...right]);
}

const capped = (c: Conjunction[]): Conjunction[] | null => (c.length > MAX_CONJUNCTIONS ? null : c);

export function both(a: Conjunction[], b: Conjunction[]): Conjunction[] | null {
  if (a.length * b.length > MAX_CONJUNCTIONS) return null;
  return a.flatMap((x) => b.map((y) => [...x, ...y]));
}

const holds = (a: CmpAtom, v: Value): boolean =>
  a.kind === 'in'
    ? compare(a.op, v, a.list)
    : a.flipped
      ? compare(a.op, a.literal, v)
      : compare(a.op, v, a.literal);

const isEquality = (a: CmpAtom): a is Extract<Atom, { kind: 'cmp' }> =>
  a.kind === 'cmp' && a.op === '==';

/**
 * Values that stand for EVERY value the attribute can have if `atoms` all hold, or null if there
 * is no such short list. Exists only when an `==` or `IN [..]` pins the value down. `extra` are
 * more atoms the values will be tested with.
 */
function candidates(atoms: CmpAtom[], extra: CmpAtom[]): Value[] | null {
  let values: Value[] | null = null;
  const list = atoms.find((a) => a.kind === 'in' && a.op === 'IN');
  const text = atoms.find((a) => isEquality(a) && typeof a.literal !== 'number');
  const number = atoms.find(isEquality);
  if (list?.kind === 'in') {
    values = list.list;
  } else if (text?.kind === 'cmp') {
    // == "5" also accepts the number 5.
    values = [text.literal];
    if (typeof text.literal === 'string' && compare('==', Number(text.literal), text.literal))
      values.push(Number(text.literal));
  } else if (number?.kind === 'cmp') {
    // == 5 also accepts "5", "5.0", ...: those only differ when compared with text.
    const literals = [...atoms, ...extra].flatMap((a) => (a.kind === 'in' ? a.list : [a.literal]));
    if (literals.some((l) => typeof l === 'string')) return null;
    if ([...atoms, ...extra].some((a) => a.kind === 'cmp' && a.op === 'CONTAINS')) return null;
    values = [number.literal, String(number.literal)];
  }
  return values?.filter((v) => atoms.every((a) => holds(a, v))) ?? null;
}

interface Bounds {
  low: number;
  lowOpen: boolean;
  high: number;
  highOpen: boolean;
}

const FLIP: Partial<Record<CompareOp, CompareOp>> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' };

/** `attribute op number`, or null if the atom is not a numeric ordering. */
function ordering(a: CmpAtom): { op: CompareOp; n: number } | null {
  if (a.kind !== 'cmp' || typeof a.literal !== 'number' || !FLIP[a.op]) return null;
  return { op: a.flipped ? (FLIP[a.op] as CompareOp) : a.op, n: a.literal };
}

function bounds(atoms: CmpAtom[]): Bounds {
  const b: Bounds = { low: -Infinity, lowOpen: true, high: Infinity, highOpen: true };
  for (const a of atoms) {
    const o = ordering(a);
    if (!o) continue;
    const open = o.op === '>' || o.op === '<';
    if (o.op.startsWith('>')) {
      if (o.n > b.low || (o.n === b.low && open)) [b.low, b.lowOpen] = [o.n, open];
    } else if (o.n < b.high || (o.n === b.high && open)) [b.high, b.highOpen] = [o.n, open];
  }
  return b;
}

function byKey(c: Conjunction): Map<string, CmpAtom[]> {
  const map = new Map<string, CmpAtom[]>();
  for (const a of c) {
    if (a.kind === 'cmp' || a.kind === 'in') map.set(a.key, [...(map.get(a.key) ?? []), a]);
  }
  return map;
}

/** True only if no task or worker can satisfy the conjunction. */
export function impossible(c: Conjunction): boolean {
  if (c.some((a) => a.kind === 'const' && !a.value)) return true;
  for (const atoms of byKey(c).values()) {
    if (candidates(atoms, [])?.length === 0) return true;
    const b = bounds(atoms);
    if (b.low > b.high || (b.low === b.high && (b.lowOpen || b.highOpen))) return true;
  }
  return false;
}

/** True only if the expression is true whenever the conjunction holds. */
export function implies(c: Conjunction, ast: Ast, bare: BareScope): boolean {
  if (ast.type === 'logical') {
    const left = implies(c, ast.left, bare);
    const right = implies(c, ast.right, bare);
    return ast.op === 'AND' ? left && right : left || right;
  }
  const want = atomOf(ast, bare);
  if (want.kind === 'const') return want.value;
  if (c.some((a) => JSON.stringify(a) === JSON.stringify(want))) return true;
  if (want.kind === 'opaque') return false;
  const atoms = byKey(c).get(want.key) ?? [];
  const values = candidates(atoms, [want]);
  if (values) return values.every((v) => holds(want, v));
  const o = ordering(want);
  if (!o) return false;
  const b = bounds(atoms);
  if (o.op === '>') return b.low > o.n || (b.low === o.n && b.lowOpen);
  if (o.op === '>=') return b.low >= o.n;
  if (o.op === '<') return b.high < o.n || (b.high === o.n && b.highOpen);
  return b.high <= o.n;
}
