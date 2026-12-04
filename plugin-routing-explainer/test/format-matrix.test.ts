import { formatDuration, reasonText } from '../src/format';
import { classify, countByClass, filterRows, sortRows } from '../src/matrix';
import { canUseExplainer } from '../src/access';
import { reportFor } from './helpers';

describe('formatDuration', () => {
  it.each([
    [0, '0s'],
    [59, '59s'],
    [60, '1m 00s'],
    [125, '2m 05s'],
    [3600, '1h 00m'],
    [3725, '1h 02m'],
    [-5, '0s'],
  ])('%s -> %s', (s, out) => expect(formatDuration(s)).toBe(out));
});

describe('canUseExplainer', () => {
  it('allows supervisors and admins only', () => {
    expect(canUseExplainer(['supervisor'])).toBe(true);
    expect(canUseExplainer(['agent', 'admin'])).toBe(true);
    expect(canUseExplainer(['agent'])).toBe(false);
    expect(canUseExplainer(undefined)).toBe(false);
  });
});

describe('matrix on real reports', () => {
  it('chatCapacityFull: near-miss workers carry a capacity reason', () => {
    const r = reportFor('chatCapacityFull');
    const t = r.currentTargetIndex ?? 0;
    const counts = countByClass(r.workers, t);
    expect(counts.eligible).toBe(0);
    expect(counts.near_miss).toBeGreaterThan(0);
    const near = filterRows(r.workers, 'near_miss', t);
    const texts = near.flatMap((w) => w.cells[t]!.reasons.map(reasonText));
    expect(texts.join(' ')).toMatch(/capacity/i);
    expect(filterRows(r.workers, 'all', t)).toHaveLength(r.workers.length);
  });

  it('sorts eligible/near-miss before blocked, and by name or activity', () => {
    const r = reportFor('chatCapacityFull');
    const t = r.currentTargetIndex ?? 0;
    const byStatus = sortRows(r.workers, 'status', t).map((w) => classify(w.cells[t]!));
    expect(byStatus).toEqual([...byStatus].sort((a, b) => order(a) - order(b)));
    const names = sortRows(r.workers, 'name', t).map((w) => w.friendlyName);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    const acts = sortRows(r.workers, 'activity', t).map((w) => w.activityName);
    expect(acts).toEqual([...acts].sort((a, b) => a.localeCompare(b)));
  });

  it('classifies a missing target column safely', () => {
    const r = reportFor('noSkillMatch');
    expect(filterRows(r.workers, 'eligible', 99)).toEqual([]);
    expect(countByClass(r.workers, 99)).toEqual({ eligible: 0, near_miss: 0, blocked: 0 });
  });
});

const order = (c: string) => (c === 'eligible' ? 0 : c === 'near_miss' ? 1 : 2);
