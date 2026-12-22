import * as React from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { lint } from '../../serverless/src/lint';
import { brokenWorkspace } from '../../serverless/test/lint-fixtures';
import { ApiError } from '../src/api';
import { selectTask } from '../src/selection';
import { ExplainerView } from '../src/views/ExplainerView';
import { fakeApi, renderWithTheme, reportFor } from './helpers';

const openTab = () => fireEvent.click(screen.getByRole('tab', { name: 'Workflow health' }));

describe('Workflow health tab', () => {
  it('checks only once the tab is opened, then shows every finding', async () => {
    const report = lint(brokenWorkspace());
    const api = fakeApi({ lint: jest.fn().mockResolvedValue(report) });
    renderWithTheme(<ExplainerView api={api} />);
    await act(async () => undefined);
    expect(api.lint).not.toHaveBeenCalled();
    openTab();
    const shown = await screen.findByTestId('lint-report');
    expect(api.lint).toHaveBeenCalledTimes(1);
    for (const f of report.findings) expect(shown).toHaveTextContent(f.message);
    expect(shown).toHaveTextContent('Workflow "Main"');
    expect(shown).toHaveTextContent('Possible warning');
  });

  it('says so when nothing is wrong', async () => {
    const report = { ...lint(brokenWorkspace()), findings: [] };
    renderWithTheme(<ExplainerView api={fakeApi({ lint: jest.fn().mockResolvedValue(report) })} />);
    openTab();
    expect(await screen.findByText('No problems found.')).toBeInTheDocument();
  });

  it('shows a friendly error and can check again', async () => {
    const check = jest
      .fn()
      .mockRejectedValueOnce(new ApiError('Slow down.', 'rate_limited', 503))
      .mockResolvedValueOnce(lint(brokenWorkspace()));
    renderWithTheme(<ExplainerView api={fakeApi({ lint: check })} />);
    openTab();
    expect(await screen.findByText('Slow down.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByTestId('lint-report');
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('goes back to the task tab when another part of Flex asks to explain a task', async () => {
    const api = fakeApi({
      lint: jest.fn().mockResolvedValue(lint(brokenWorkspace())),
      report: jest.fn().mockResolvedValue(reportFor('backlog')),
    });
    renderWithTheme(<ExplainerView api={api} />);
    openTab();
    await screen.findByTestId('lint-report');
    act(() => selectTask('WT' + 'e'.repeat(32)));
    await screen.findByTestId('report');
    expect(screen.getByRole('tab', { name: 'Explain a task' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});
