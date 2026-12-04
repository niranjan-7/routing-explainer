import type { WorkerCell, WorkerRow } from './types';

export type ShowMode = 'all' | 'eligible' | 'near_miss';
export type SortKey = 'status' | 'name' | 'activity';
export type CellClass = 'eligible' | 'near_miss' | 'blocked';

/**
 * eligible  : can take the task now.
 * near_miss : passes the expressions but is held back by activity, capacity or channel.
 * blocked   : fails an expression.
 */
export function classify(cell: WorkerCell): CellClass {
  if (cell.eligible) return 'eligible';
  return cell.reasons.some((r) => r.code === 'expression_failed') ? 'blocked' : 'near_miss';
}

const RANK: Record<CellClass, number> = { eligible: 0, near_miss: 1, blocked: 2 };

export function filterRows(rows: WorkerRow[], mode: ShowMode, target: number): WorkerRow[] {
  if (mode === 'all') return rows;
  const want: CellClass = mode === 'eligible' ? 'eligible' : 'near_miss';
  return rows.filter((r) => {
    const cell = r.cells[target];
    return cell !== undefined && classify(cell) === want;
  });
}

export function sortRows(rows: WorkerRow[], key: SortKey, target: number): WorkerRow[] {
  const name = (a: WorkerRow, b: WorkerRow) =>
    a.friendlyName.localeCompare(b.friendlyName, undefined, { sensitivity: 'base' });
  const rank = (r: WorkerRow) => {
    const cell = r.cells[target];
    return cell ? RANK[classify(cell)] : 3;
  };
  const cmp: Record<SortKey, (a: WorkerRow, b: WorkerRow) => number> = {
    status: (a, b) => rank(a) - rank(b) || name(a, b),
    name,
    activity: (a, b) => a.activityName.localeCompare(b.activityName) || name(a, b),
  };
  return [...rows].sort(cmp[key]);
}

export function countByClass(rows: WorkerRow[], target: number): Record<CellClass, number> {
  const out: Record<CellClass, number> = { eligible: 0, near_miss: 0, blocked: 0 };
  for (const r of rows) {
    const c = r.cells[target];
    if (c) out[classify(c)]++;
  }
  return out;
}
