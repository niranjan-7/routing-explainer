import * as React from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { buildHistory, readStory } from '../../serverless/src/history';
import { ACCEPTED, SKILLED, TASK } from '../../serverless/test/history-fixtures';
import { DownloadReport } from '../src/components/DownloadReport';
import { hideNames, makeDownload, type Exportable, type Format } from '../src/export';
import type { RoutingReport } from '../src/types';
import { renderWithTheme, reportFor } from './helpers';

const report = (change: (r: RoutingReport) => void = () => undefined): Exportable => {
  const data = JSON.parse(JSON.stringify(reportFor('chatCapacityFull'))) as RoutingReport;
  change(data);
  return { kind: 'report', data };
};
const history = (): Exportable => ({
  kind: 'history',
  data: buildHistory(readStory(TASK, ACCEPTED), [
    {
      sid: 'WK_dan',
      friendlyName: 'dan',
      attributes: SKILLED,
      activitySid: 'WA_on',
      activityName: 'Available',
      available: true,
      deleted: true,
      activityEvidence: 'recorded',
      attributesEvidence: 'guess',
    },
  ]),
});
const FORMATS: Format[] = ['md', 'json', 'html'];
const NAMES = /\b(ann|ben|cara|dev|eli|fay|dan)\b|WK_/i;

describe('makeDownload', () => {
  it.each(FORMATS)('%s holds the verdict, the workers and the rules', (format) => {
    const { content, name } = makeDownload(report(), format, false);
    expect(content).toContain('0 workers can take this task right now');
    expect(content).toContain('ann');
    expect(content).toMatch(/skills HAS (\\?"|&quot;)support/);
    expect(name).toMatch(new RegExp(`^routing-report-\\w{6}-20261204-\\d{6}\\.${format}$`));
  });

  it.each(FORMATS)('%s holds what happened to a finished task', (format) => {
    const { content } = makeDownload(history(), format, false);
    expect(content).toContain('ben accepted this task');
    expect(content).toContain('timeout');
    expect(content).toContain('guess');
  });

  it.each(FORMATS)('%s leaves out every name and worker SID when asked', (format) => {
    for (const e of [report(), history()]) {
      expect(makeDownload(e, format, false).content).toMatch(NAMES);
      const { content } = makeDownload(e, format, true);
      expect(content).not.toMatch(NAMES);
      expect(content).toContain('Worker 1');
    }
  });

  it('does not call an unused default filter a failed match', () => {
    const data = reportFor('noSkillMatch');
    const { content } = makeDownload({ kind: 'report', data }, 'md', true);
    expect(content).toContain('| Default filter | Not needed |');
    expect(content).toContain('| Language | No match |');
  });

  it('keeps the queue rule and the step rule apart', () => {
    const { content } = makeDownload(history(), 'md', false);
    expect(content).toContain('`(skills HAS "support") AND (task.lang IN worker.langs)`');
  });

  it('writes valid JSON that says what it is', () => {
    const json = JSON.parse(makeDownload(report(), 'json', true).content) as object;
    expect(json).toMatchObject({ kind: 'report', namesHidden: true, currentTargetIndex: 0 });
  });

  it('cannot be broken by names, attributes or expressions', () => {
    const evil = '<img src=x onerror=alert(1)>|`*_[a](javascript:x)';
    const e = report((r) => {
      r.workers[0]!.friendlyName = evil;
      r.targetTrace[0]!.combinedExpression = `a == "${evil}\n## no"`;
    });
    const html = makeDownload(e, 'html', false).content;
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/<script|https?:/);
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(page.querySelectorAll('img, script, a')).toHaveLength(0);
    expect(page.body.textContent).toContain(evil);

    const md = makeDownload(e, 'md', false).content;
    expect(md).not.toMatch(/^## no/m);
    expect(md).toContain('\\<img src=x onerror=alert(1)\\>\\|\\`\\*\\_\\[a\\]');
    // Every row of a table has as many cells as its header.
    const cells = (l: string) => l.replace(/\\\\|\\\|/g, '').split('|').length;
    const tables = md.split('\n\n').filter((b) => b.startsWith('| '));
    expect(tables.length).toBeGreaterThan(3);
    for (const t of tables) expect(new Set(t.split('\n').map(cells)).size).toBe(1);
  });
});

describe('hideNames', () => {
  const clean = (names: string[], text: string): string => {
    const e = report((r) => {
      const w = r.workers[0]!;
      r.workers = names.map((n, i) => ({ ...w, sid: `WK${i}`, friendlyName: n }));
      r.verdict.summary = text;
    });
    return (hideNames(e).data as RoutingReport).verdict.summary;
  };
  it('finds names inside text, in any case, longest first', () => {
    expect(clean(['ann', 'ann lee'], 'Ann Lee, ann; "ANN" ann')).toBe(
      'Worker 2, Worker 1; "Worker 1" Worker 1',
    );
  });
  it('replaces whole words only', () =>
    expect(clean(['ann'], 'annual planning by ann_x')).toBe('annual planning by Worker 1_x'));
  it('handles names with special characters and other alphabets', () =>
    expect(clean(['a.b+c@x.io', 'Zoë', '李雷'], 'a.b+c@x.io, Zoë; 李雷')).not.toMatch(
      /a\.b|Zoë|李/,
    ));
  it('replaces adjacent names', () =>
    expect(clean(['ann'], 'ann ann ann ann')).toBe('Worker 1 Worker 1 Worker 1 Worker 1'));
  it('does not change the original', () => {
    const e = report();
    const before = JSON.stringify(e);
    hideNames(e);
    expect(JSON.stringify(e)).toBe(before);
  });
  it('copes with no workers', () => expect(clean([], 'nobody')).toBe('nobody'));
});

describe('DownloadReport', () => {
  it('saves the chosen format, without names unless asked', async () => {
    const saved: { name: string; blob: Blob }[] = [];
    let blob: Blob;
    URL.createObjectURL = jest.fn((b: Blob) => ((blob = b), 'blob:x'));
    URL.revokeObjectURL = jest.fn();
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push({ name: this.download, blob });
    });
    renderWithTheme(<DownloadReport of={report()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    fireEvent.change(screen.getByLabelText('Download as'), { target: { value: 'html' } });
    fireEvent.click(screen.getByLabelText('Hide worker names'));
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(saved.map((s) => s.name.split('.').pop())).toEqual(['md', 'html']);
    expect(saved[1]!.blob.type).toContain('text/html');
    // Same data, but the second one has names in it.
    expect(saved[0]!.blob.size).toBe(new Blob([makeDownload(report(), 'md', true).content]).size);
    expect(document.querySelector('a[download]')).toBeNull();
    click.mockRestore();
  });
});
