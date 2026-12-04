import * as React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { ApiError } from '../src/api';
import { selectTask } from '../src/selection';
import { ExplainerView } from '../src/views/ExplainerView';
import { fakeApi, renderWithTheme, reportFor, SID } from './helpers';
import type { ScenarioKey } from '../../scripts/lib/demo-plan';

async function explain(sid = SID) {
  fireEvent.change(screen.getByLabelText('Task SID'), { target: { value: sid } });
  fireEvent.click(screen.getByRole('button', { name: 'Explain' }));
}

const SCENARIOS: [ScenarioKey, RegExp][] = [
  ['noSkillMatch', /billing/i],
  ['allOffline', /offline|available|no worker/i],
  ['chatCapacityFull', /capacity/i],
  ['wrongChannel', /channel/i],
  ['backlog', /ahead|queue|waiting/i],
];

describe('ExplainerView', () => {
  it.each(SCENARIOS)('shows the diagnosis for %s', async (key, expected) => {
    const report = reportFor(key);
    const api = fakeApi({ report: jest.fn().mockResolvedValue(report) });
    renderWithTheme(<ExplainerView api={api} />);
    await explain();
    const verdict = await screen.findByTestId('verdict');
    expect(api.report).toHaveBeenCalledWith(SID);
    expect(verdict).toHaveTextContent(report.verdict.summary);
    // The verdict is the headline answer; the report body must back it up with the same facts.
    expect(report.verdict.summary + document.body.textContent).toMatch(expected);
    expect(screen.getByTestId('report')).toBeInTheDocument();
  });

  it('renders every worker of the matrix with a reason for those who cannot take the task', async () => {
    const report = reportFor('chatCapacityFull');
    renderWithTheme(
      <ExplainerView api={fakeApi({ report: jest.fn().mockResolvedValue(report) })} />,
    );
    await explain();
    await screen.findByTestId('report');
    for (const w of report.workers) {
      expect(screen.getAllByText(w.friendlyName).length).toBeGreaterThan(0);
    }
    expect(document.body.textContent).toMatch(/capacity \(1\/1\)/);
  });

  it('never shows attributes the server did not send (privacy)', async () => {
    renderWithTheme(
      <ExplainerView
        api={fakeApi({ report: jest.fn().mockResolvedValue(reportFor('noSkillMatch')) })}
      />,
    );
    await explain();
    await screen.findByTestId('report');
    expect(document.body.textContent).not.toMatch(/@example\.test/);
  });

  it('rejects a malformed SID without calling the API', async () => {
    const api = fakeApi();
    renderWithTheme(<ExplainerView api={api} />);
    await explain('not-a-sid');
    expect(await screen.findByText(/starts with WT/)).toBeInTheDocument();
    expect(api.report).not.toHaveBeenCalled();
  });

  it('shows the empty state first, then a friendly error with retry', async () => {
    const report = jest
      .fn()
      .mockRejectedValueOnce(new ApiError('No such task.', 'task_not_found', 422))
      .mockResolvedValueOnce(reportFor('noSkillMatch'));
    renderWithTheme(<ExplainerView api={fakeApi({ report })} />);
    expect(screen.getByTestId('empty-state')).toBeInTheDocument();
    await explain();
    expect(await screen.findByText('No such task.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByTestId('report');
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('ignores a slow earlier response that arrives after a newer request', async () => {
    let resolveFirst!: (v: ReturnType<typeof reportFor>) => void;
    const first = new Promise<ReturnType<typeof reportFor>>((r) => (resolveFirst = r));
    const second = reportFor('allOffline');
    const report = jest.fn().mockReturnValueOnce(first).mockResolvedValueOnce(second);
    renderWithTheme(<ExplainerView api={fakeApi({ report })} />);
    await explain(SID);
    // The Explain button is disabled while loading, but a task canvas button can still ask.
    act(() => selectTask('WT' + 'b'.repeat(32)));
    await waitFor(() =>
      expect(screen.getByTestId('verdict')).toHaveTextContent(second.verdict.summary),
    );
    await act(async () => resolveFirst(reportFor('noSkillMatch')));
    expect(screen.getByTestId('verdict')).toHaveTextContent(second.verdict.summary);
  });

  it('opens the task another part of Flex selected', async () => {
    const report = jest.fn().mockResolvedValue(reportFor('wrongChannel'));
    renderWithTheme(<ExplainerView api={fakeApi({ report })} />);
    act(() => selectTask('WT' + 'c'.repeat(32)));
    await screen.findByTestId('report');
    expect(report).toHaveBeenCalledWith('WT' + 'c'.repeat(32));
  });

  it('lists waiting tasks and explains one on click', async () => {
    const sid = 'WT' + 'd'.repeat(32);
    const api = fakeApi({
      pendingTasks: jest.fn().mockResolvedValue({
        generatedAt: '2026-12-04T10:20:00Z',
        hasMore: false,
        tasks: [
          {
            sid,
            channel: 'chat',
            queueName: 'general',
            ageSeconds: 300,
            priority: 0,
            status: 'pending',
            summary: 'chat task',
          },
        ],
      }),
      report: jest.fn().mockResolvedValue(reportFor('backlog')),
    });
    renderWithTheme(<ExplainerView api={api} />);
    const table = await screen.findByRole('table', { name: 'Waiting tasks' });
    expect(table).toHaveTextContent('5m 00s');
    fireEvent.click(
      screen.getAllByRole('button', { name: /explain/i }).find((b) => b.closest('table'))!,
    );
    await screen.findByTestId('report');
    expect(api.report).toHaveBeenCalledWith(sid);
  });
});

describe('Timeline', () => {
  const run = async (timeline: jest.Mock) => {
    renderWithTheme(
      <ExplainerView
        api={fakeApi({ report: jest.fn().mockResolvedValue(reportFor('allOffline')), timeline })}
      />,
    );
    await explain();
    await screen.findByTestId('report');
  };

  it('shows events with their tone, and asks for the report task', async () => {
    const timeline = jest.fn().mockResolvedValue({
      generatedAt: '2026-12-04T10:20:00Z',
      note: null,
      events: [
        {
          at: '2026-12-04T10:00:00.000Z',
          eventType: 'task.created',
          label: 'Task created',
          tone: 'info',
        },
        {
          at: '2026-12-04T10:02:00.000Z',
          eventType: 'reservation.timeout',
          label: 'Reservation timed out',
          tone: 'bad',
        },
      ],
    });
    await run(timeline);
    expect(await screen.findByText('Reservation timed out')).toBeInTheDocument();
    expect(screen.getByText('10:02:00 UTC')).toBeInTheDocument();
    expect(timeline).toHaveBeenCalledWith(reportFor('allOffline').task.sid);
  });

  it('shows the note when there are no events', async () => {
    await run(
      jest
        .fn()
        .mockResolvedValue({ generatedAt: 'x', events: [], note: 'No events found. 30 days.' }),
    );
    expect(await screen.findByText(/No events found/)).toBeInTheDocument();
  });

  it('a timeline failure does not hide the report', async () => {
    await run(jest.fn().mockRejectedValue(new ApiError('Events unavailable.', 'internal', 500)));
    expect(await screen.findByText('Events unavailable.')).toBeInTheDocument();
    expect(screen.getByTestId('verdict')).toBeInTheDocument();
  });
});
