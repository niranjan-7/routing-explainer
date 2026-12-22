import * as React from 'react';
import { fireEvent, screen, within } from '@testing-library/react';
import { overview } from '../../serverless/src/overview';
import { demoOverview } from '../../serverless/test/overview-fixtures';
import { ApiError } from '../src/api';
import { CAUSES, groupByCause } from '../src/overview';
import type { OverviewResponse, OverviewTask } from '../src/types';
import { ExplainerView } from '../src/views/ExplainerView';
import { fakeApi, renderWithTheme, reportFor } from './helpers';

const sid = (n: number) => 'WT' + String(n).padStart(32, '0');
/** The real overview of the demo tasks, with SIDs the view accepts. */
const demo = (): OverviewResponse => {
  const o = overview(demoOverview(), new Date('2026-12-04T10:20:00Z'));
  return { ...o, tasks: o.tasks.map((t, i) => ({ ...t, sid: sid(i) })) };
};
const open = () => fireEvent.click(screen.getByRole('tab', { name: 'Stuck tasks' }));

describe('Stuck tasks tab', () => {
  it('groups the demo tasks by cause, and only loads when opened', async () => {
    const api = fakeApi({ overview: jest.fn().mockResolvedValue(demo()) });
    renderWithTheme(<ExplainerView api={api} />);
    expect(api.overview).not.toHaveBeenCalled();
    open();
    await screen.findByTestId('overview');
    expect(screen.getByText('No worker matches: 1 of 5')).toBeInTheDocument();
    expect(screen.getByText('Matching workers are not available: 1 of 5')).toBeInTheDocument();
    const busy = screen.getByTestId('cause-at_capacity');
    expect(busy).toHaveTextContent('Matching workers are busy: 3 of 5');
    expect(busy).toHaveTextContent('General (2)');
    expect(busy).toHaveTextContent('VIP (1)');
  });

  it('explains a task on click, in the first tab', async () => {
    const report = jest.fn().mockResolvedValue(reportFor('noSkillMatch'));
    renderWithTheme(
      <ExplainerView api={fakeApi({ report, overview: jest.fn().mockResolvedValue(demo()) })} />,
    );
    open();
    const row = await screen.findByTestId(`stuck-${sid(0)}`);
    fireEvent.click(within(row).getByRole('button'));
    await screen.findByTestId('report');
    expect(report).toHaveBeenCalledWith(sid(0));
    expect(screen.getByRole('tab', { name: 'Explain a task' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('shortens long queues and says when tasks were left out', async () => {
    const one = demo().tasks[0]!;
    const tasks = Array.from({ length: 8 }, (_x, i) => ({ ...one, sid: sid(i) }));
    const data = { ...demo(), tasks, hasMore: true };
    renderWithTheme(
      <ExplainerView api={fakeApi({ overview: jest.fn().mockResolvedValue(data) })} />,
    );
    open();
    await screen.findByTestId('overview');
    expect(screen.getByText(/covers the 8 oldest/)).toBeInTheDocument();
    expect(screen.getAllByTestId(/^stuck-/)).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 8 in Billing' }));
    expect(screen.getAllByTestId(/^stuck-/)).toHaveLength(8);
  });

  it('handles nothing waiting, and errors', async () => {
    const load = jest
      .fn()
      .mockRejectedValueOnce(new ApiError('Slow down.', 'rate_limited', 503))
      .mockResolvedValueOnce({ ...demo(), tasks: [] });
    renderWithTheme(<ExplainerView api={fakeApi({ overview: load })} />);
    open();
    const alert = await screen.findByText('Slow down.');
    const panel = alert.closest('[role="tabpanel"]') as HTMLElement;
    fireEvent.click(within(panel).getByRole('button', { name: 'Refresh' }));
    await screen.findByText('Why every waiting task is waiting, grouped by cause.');
    expect(await within(panel).findByText(/No tasks are waiting/)).toBeInTheDocument();
  });
});

describe('groupByCause', () => {
  const task = (cause: string, queueName: string | null) =>
    ({ cause, queueName }) as unknown as OverviewTask;
  it('puts the largest queue first and never loses a task', () => {
    const tasks = [
      task('at_capacity', 'A'),
      task('at_capacity', 'B'),
      task('at_capacity', 'B'),
      ...CAUSES.map((c) => task(c.cause, null)),
    ];
    const groups = groupByCause(tasks);
    expect(groups.map((g) => g.cause)).toEqual(CAUSES.map((c) => c.cause));
    expect(groups.reduce((n, g) => n + g.count, 0)).toBe(tasks.length);
    const busy = groups.find((g) => g.cause === 'at_capacity')!;
    expect(busy.queues.map((q) => q.queueName)).toEqual(['B', 'A', 'No queue']);
  });
});
