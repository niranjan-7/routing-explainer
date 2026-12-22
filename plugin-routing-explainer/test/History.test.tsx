import * as React from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { buildHistory, readStory, type PastWorker } from '../../serverless/src/history';
import { ACCEPTED, CANCELED, SKILLED, TASK } from '../../serverless/test/history-fixtures';
import { ApiError } from '../src/api';
import type { FinishedTasksResponse } from '../src/types';
import { ExplainerView } from '../src/views/ExplainerView';
import { fakeApi, renderWithTheme, reportFor } from './helpers';

const worker = (name: string, over: Partial<PastWorker> = {}): PastWorker => ({
  sid: `WK_${name}`,
  friendlyName: name,
  attributes: SKILLED,
  activitySid: 'WA_on',
  activityName: 'Available',
  available: true,
  deleted: false,
  activityEvidence: 'recorded',
  attributesEvidence: 'recorded',
  ...over,
});
const history = (events = ACCEPTED) =>
  buildHistory(readStory(TASK, events), [
    worker('ben'),
    worker('dan', { deleted: true }),
    worker('zoe', { attributes: {}, attributesEvidence: 'guess' }),
  ]);
const gone = () => jest.fn().mockRejectedValue(new ApiError('gone', 'task_not_found', 422));
const explain = () => {
  fireEvent.change(screen.getByLabelText('Task SID'), { target: { value: TASK } });
  fireEvent.click(screen.getByRole('button', { name: 'Explain' }));
};

describe('finished tasks', () => {
  it('shows what happened when the task no longer exists', async () => {
    const api = fakeApi({ report: gone(), history: jest.fn().mockResolvedValue(history()) });
    renderWithTheme(<ExplainerView api={api} />);
    explain();
    const shown = await screen.findByTestId('history');
    expect(api.history).toHaveBeenCalledWith(TASK);
    expect(within(shown).getByTestId('history-summary')).toHaveTextContent(
      'ben accepted this task',
    );
    expect(shown).toHaveTextContent('Not answered in time after 30s');
    expect(shown).toHaveTextContent('lang == "fr"');
    expect(screen.getByTestId('past-dan')).toHaveTextContent('deleted since');
    expect(shown).not.toHaveTextContent('secret');
  });

  it('hides workers who did not match until asked, and marks guesses', async () => {
    const api = fakeApi({ report: gone(), history: jest.fn().mockResolvedValue(history()) });
    renderWithTheme(<ExplainerView api={api} />);
    explain();
    await screen.findByTestId('history');
    expect(screen.queryByTestId('past-zoe')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 who did not match' }));
    expect(screen.getByTestId('past-zoe')).toHaveTextContent('guess');
    expect(screen.getByTestId('past-ben')).not.toHaveTextContent('guess');
  });

  it('shows the history of an assigned task instead of how it would route now', async () => {
    const report = reportFor('noSkillMatch');
    report.task.assignmentStatus = 'assigned';
    const api = fakeApi({
      report: jest.fn().mockResolvedValue(report),
      history: jest.fn().mockResolvedValue(history(ACCEPTED.slice(0, -1))),
    });
    renderWithTheme(<ExplainerView api={api} />);
    explain();
    await screen.findByTestId('history');
    expect(screen.queryByTestId('report')).not.toBeInTheDocument();
  });

  it('does not ask for the history when the report failed for another reason', async () => {
    const report = jest.fn().mockRejectedValue(new ApiError('Slow down.', 'rate_limited', 503));
    const api = fakeApi({ report });
    renderWithTheme(<ExplainerView api={api} />);
    explain();
    expect(await screen.findByText('Slow down.')).toBeInTheDocument();
    expect(api.history).not.toHaveBeenCalled();
  });

  it('lists finished tasks when the tab is opened, and explains one', async () => {
    const list: FinishedTasksResponse = {
      generatedAt: '',
      tasks: [
        {
          sid: TASK,
          endedAt: '2026-12-20T10:02:00.000Z',
          outcome: 'canceled',
          reason: 'hangup',
          channel: 'chat',
          queueName: 'Everyone',
          workflowName: 'Main',
        },
      ],
    };
    const api = fakeApi({
      finished: jest.fn().mockResolvedValue(list),
      report: gone(),
      history: jest.fn().mockResolvedValue(history(CANCELED)),
    });
    renderWithTheme(<ExplainerView api={api} />);
    expect(api.finished).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Finished tasks' }));
    const row = await screen.findByTestId(`finished-${TASK}`);
    expect(row).toHaveTextContent('2026-12-20 10:02:00 UTC');
    expect(row).toHaveTextContent('hangup');
    fireEvent.click(within(row).getByRole('button'));
    expect(await screen.findByTestId('history-summary')).toHaveTextContent('was canceled');
    expect(screen.getAllByTestId(/^history-step-/)).toHaveLength(3);
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Explain a task' })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
  });
});
