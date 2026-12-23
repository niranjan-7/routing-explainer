import { SCENARIOS } from '../../scripts/lib/demo-plan';
import { buildReport, RuleCache } from '../src/report';
import { dataFor } from './fixtures';

const NOW = new Date('2026-12-04T11:00:00Z');

describe('RuleCache', () => {
  it('changes nothing in a report, also when tasks share it', () => {
    const { workers } = dataFor('backlog');
    const rules = new RuleCache(workers, false);
    for (const { key } of SCENARIOS) {
      const data = { ...dataFor(key), workers };
      expect(buildReport(data, NOW, { rules })).toEqual(buildReport(data, NOW));
    }
  });

  it('keeps tasks apart that ask for different things', () => {
    const { workers } = dataFor('backlog');
    const rules = new RuleCache(workers, true);
    const matching = (lang: string) =>
      rules
        .check('task.lang IN worker.languages', 'strict', { lang })!
        .answers.flatMap((a, i) => (a.match ? [workers[i]!.friendlyName] : []));
    expect(matching('fr')).toEqual(['fay']);
    expect(matching('es')).toEqual(['ben', 'cara']);
    expect(matching('fr')).toEqual(['fay']);
  });

  it('leaves only the explanations out when brief', () => {
    const data = dataFor('noSkillMatch');
    const brief = buildReport(data, NOW, { rules: new RuleCache(data.workers, true) });
    const full = buildReport(data, NOW);
    const without = (r: typeof full) =>
      JSON.parse(JSON.stringify(r, (k, v) => (k === 'clauses' ? [] : v))) as unknown;
    expect(brief.workers).not.toEqual(full.workers);
    expect(without(brief)).toEqual(without(full));
  });

  it('refuses other workers than it was made for', () => {
    const rules = new RuleCache(dataFor('backlog').workers, true);
    expect(() => buildReport(dataFor('backlog'), NOW, { rules })).toThrow('other workers');
  });
});
