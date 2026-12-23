import * as React from 'react';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { gaps } from '../../serverless/src/gaps';
import { demoOverview } from '../../serverless/test/overview-fixtures';
import { ApiError } from '../src/api';
import { skillText } from '../src/format';
import type { GapsResponse } from '../src/types';
import { ExplainerView } from '../src/views/ExplainerView';
import { fakeApi, renderWithTheme, reportFor } from './helpers';

const d = demoOverview();
const real = (days: number, over: Partial<GapsResponse> = {}): GapsResponse => ({
  ...gaps(
    {
      ...d,
      workflows: [{ sid: 'WW1', ...d.workflows.WW1! }],
      tasks: d.tasks.map((t, i) => ({
        sid: 'WT' + String(i).padStart(32, '0'),
        createdMs: 0,
        attributes: t.attributes,
        workflowSid: 'WW1',
      })),
      canceled: new Set(['WT' + '0'.repeat(32)]),
      complete: true,
    },
    days,
  ),
  ...over,
});
const openTab = () => fireEvent.click(screen.getByRole('tab', { name: 'Skill gaps' }));

describe('Skill gaps tab', () => {
  it('loads once opened and shows skills and tasks few can take', async () => {
    const report = jest.fn().mockResolvedValue(reportFor('noSkillMatch'));
    const api = fakeApi({ gaps: jest.fn().mockResolvedValue(real(7)), report });
    renderWithTheme(<ExplainerView api={api} />);
    await act(async () => undefined);
    expect(api.gaps).not.toHaveBeenCalled();
    openTab();
    const shown = await screen.findByTestId('gaps');
    expect(api.gaps).toHaveBeenCalledWith(7);
    expect(shown).toHaveTextContent(
      'Of 5 tasks from the last 7 days, 1 could be taken by nobody you have today, 2 by only one worker, and 0 by only two.',
    );
    expect(within(shown).getAllByTestId('skill')[0]).toHaveTextContent('skills: billing1Nobody');
    const first = within(shown).getByTestId('gap-0');
    expect(first).toHaveTextContent('1 canceled before anyone took them');
    expect(first).toHaveTextContent('Nobody');
    expect(first).toHaveTextContent('1. Billing: (skills HAS "billing") AND ("billing" IN skills)');
    expect(shown).not.toHaveTextContent('only part of them');
    fireEvent.click(within(first).getByRole('button'));
    await screen.findByTestId('report');
    expect(report).toHaveBeenCalledWith('WT' + '0'.repeat(32));
  });

  it('shows only the answer for the period chosen last', async () => {
    const answers: ((r: GapsResponse) => void)[] = [];
    const api = fakeApi({ gaps: jest.fn(() => new Promise<GapsResponse>((r) => answers.push(r))) });
    renderWithTheme(<ExplainerView api={api} />);
    openTab();
    fireEvent.change(screen.getByLabelText('Tasks from'), { target: { value: '29' } });
    expect(api.gaps).toHaveBeenLastCalledWith(29);
    await act(async () => answers[1]!(real(29)));
    await act(async () => answers[0]!(real(7)));
    expect(screen.getByTestId('gaps')).toHaveTextContent('from the last 29 days');
  });

  it('says what is missing, and when there is nothing', async () => {
    const answer = jest
      .fn()
      .mockResolvedValueOnce(
        real(7, { complete: false, leftOut: 1, hiddenSkills: 3, hiddenGroups: 1 }),
      )
      .mockResolvedValueOnce(real(7, { tasks: 0, groups: [], skills: [] }));
    renderWithTheme(<ExplainerView api={fakeApi({ gaps: answer })} />);
    openTab();
    const shown = await screen.findByTestId('gaps');
    for (const text of [
      'only part of them',
      '1 more task left out',
      '3 more skills not',
      '1 smaller group not',
    ])
      expect(shown).toHaveTextContent(text);
    fireEvent.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Refresh' }));
    expect(
      await screen.findByText('No tasks to compare from the last 7 days.'),
    ).toBeInTheDocument();
  });

  it('shows a friendly error', async () => {
    const api = fakeApi({
      gaps: jest.fn().mockRejectedValue(new ApiError('Slow down.', 'x', 503)),
    });
    renderWithTheme(<ExplainerView api={api} />);
    openTab();
    expect(await screen.findByText('Slow down.')).toBeInTheDocument();
  });

  it('words each kind of skill', () => {
    const text = (op: string, value: unknown) =>
      skillText({ attribute: 'x', op, value, tasks: 1, workers: 1 } as Parameters<
        typeof skillText
      >[0]);
    expect(text('HAS', 'fr')).toBe('x: fr');
    expect(text('IN', ['a', 'b'])).toBe('x: a or b');
    expect(text('>=', 4)).toBe('x: 4 or more');
    expect(text('CONTAINS', 'b')).toBe('x: contains b');
  });
});
