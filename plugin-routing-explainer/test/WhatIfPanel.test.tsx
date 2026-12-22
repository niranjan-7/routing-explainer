import * as React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { suggest } from '../../serverless/src/suggest';
import { whatIf } from '../../serverless/src/whatif';
import { dataFor, workerSid } from '../../serverless/test/fixtures';
import { ApiError, type Api } from '../src/api';
import { WhatIfPanel } from '../src/components/WhatIfPanel';
import type { WhatIfChanges } from '../src/types';
import { differences, fixText, fixToDrafts, parseValue, showValue, toChanges } from '../src/whatif';
import { fakeApi, renderWithTheme, reportFor } from './helpers';

const pick = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }));
/** Answers with the real evaluation, as the Function would. */
const real = (key: Parameters<typeof dataFor>[0]) =>
  jest.fn(async (_sid: string, changes: WhatIfChanges) => {
    const data = dataFor(key);
    data.workers.forEach((w) => {
      data.workerChannels[w.sid] ??= { assigned: 0, configured: 1, available: true };
    });
    return whatIf(data, changes, new Date('2026-12-04T10:20:00Z'));
  });
const ideas = (key: Parameters<typeof dataFor>[0]) =>
  jest.fn(async () => {
    const data = dataFor(key);
    data.workers.forEach((w) => {
      data.workerChannels[w.sid] ??= { assigned: 0, configured: 1, available: true };
    });
    return suggest(data);
  });
const show = (key: Parameters<typeof dataFor>[0], over: Partial<Api> = {}) => {
  const api = fakeApi({ whatIf: real(key), ...over });
  renderWithTheme(<WhatIfPanel api={api} report={reportFor(key)} />);
  return api;
};

describe('WhatIfPanel', () => {
  it('tries a new skill and shows who could then take the task', async () => {
    const api = show('noSkillMatch');
    pick('Change', workerSid('ben'));
    pick('What', 'attr:skills');
    expect(screen.getByLabelText('New value')).toHaveValue('["support"]');
    pick('New value', '["support", "billing"]');
    press('Add change');
    expect(screen.getByText('ben: skills = ["support","billing"]')).toBeInTheDocument();
    press('Try this change');
    const result = await screen.findByTestId('what-if-result');
    expect(api.whatIf).toHaveBeenCalledWith(expect.any(String), {
      workers: { [workerSid('ben')]: { attributes: { skills: ['support', 'billing'] } } },
    });
    expect(result).toHaveTextContent('With these changes the task could route.');
    const table = within(result).getByRole('table');
    expect(table).toHaveTextContent('ben');
    expect(table).toHaveTextContent('Can take it');
    expect(table).not.toHaveTextContent('ann');
  });

  it('offers activities by name and says when the task is still stuck', async () => {
    show('noSkillMatch');
    pick('Change', workerSid('eli'));
    pick('What', 'activity');
    pick('New value', 'WA_av');
    press('Add change');
    expect(screen.getByText('eli: Activity = Available')).toBeInTheDocument();
    press('Try this change');
    expect(await screen.findByText('The task would still be stuck.')).toBeInTheDocument();
  });

  it('replaces a change to the same field, and removes changes', () => {
    show('chatCapacityFull');
    pick('Change', workerSid('ann'));
    pick('What', 'capacity');
    pick('New value', 'lots');
    press('Add change');
    expect(screen.getByText(/whole number/)).toBeInTheDocument();
    pick('New value', '2');
    press('Add change');
    pick('New value', '3');
    press('Add change');
    expect(screen.queryByText('ann: Capacity for chat = 2')).not.toBeInTheDocument();
    press('Remove ann: Capacity for chat = 3');
    expect(screen.queryByRole('button', { name: /Try/ })).not.toBeInTheDocument();
  });

  it('drops the old answer when the list changes, and one that arrives late', async () => {
    let finish!: () => void;
    const slow = jest.fn(async (sid: string, c: WhatIfChanges) => {
      await new Promise<void>((r) => (finish = r));
      return real('chatCapacityFull')(sid, c);
    });
    show('chatCapacityFull', { whatIf: slow });
    pick('What', 'capacity');
    pick('New value', '2');
    press('Add change');
    press('Try this change');
    pick('New value', '3');
    press('Add change');
    await act(async () => finish());
    expect(screen.queryByTestId('what-if-result')).not.toBeInTheDocument();
  });

  it('shows errors in plain words', async () => {
    show('noSkillMatch', {
      whatIf: jest.fn().mockRejectedValue(new ApiError('Slow down.', 'rate_limited', 503)),
    });
    pick('Change', 'task');
    pick('New value', 'fr');
    press('Add change');
    press('Try this change');
    await waitFor(() => expect(screen.getByText('Slow down.')).toBeInTheDocument());
  });

  it('suggests fixes, and tries one on click', async () => {
    const api = show('noSkillMatch', { suggest: ideas('noSkillMatch') });
    expect(api.suggest).not.toHaveBeenCalled();
    press('Suggest fixes');
    expect(await screen.findByText('ben: add "billing" to skills')).toBeInTheDocument();
    expect(screen.getByText(/worker really has/)).toBeInTheDocument();
    press('Try ben: add "billing" to skills');
    const result = await screen.findByTestId('what-if-result');
    expect(result).toHaveTextContent('With these changes the task could route.');
    expect(api.whatIf).toHaveBeenCalledWith(expect.any(String), {
      workers: { [workerSid('ben')]: { attributes: { skills: ['support', 'billing'] } } },
    });
  });

  it('says when there is nothing to suggest, and shows errors', async () => {
    const load = jest
      .fn()
      .mockRejectedValueOnce(new ApiError('Slow down.', 'rate_limited', 503))
      .mockResolvedValueOnce({ generatedAt: '', fixes: [], note: 'Nothing would help.' });
    show('noSkillMatch', { suggest: load });
    press('Suggest fixes');
    await screen.findByText('Slow down.');
    press('Suggest fixes');
    expect(await screen.findByText('Nothing would help.')).toBeInTheDocument();
    expect(screen.queryByTestId('fixes')).not.toBeInTheDocument();
  });

  it('is hidden for tasks that are not waiting', () => {
    const report = reportFor('noSkillMatch');
    report.task.assignmentStatus = 'assigned';
    renderWithTheme(<WhatIfPanel api={fakeApi()} report={report} />);
    expect(screen.queryByTestId('what-if')).not.toBeInTheDocument();
  });
});

describe('values', () => {
  it.each(['en', '5', 'true', '', '["x"]', 5, false, ['a', 1], { a: 1 }])(
    'shows %j so that it reads back the same',
    (v) => expect(parseValue(showValue(v))).toEqual({ value: v }),
  );
  it('reads plain text, removal and broken lists', () => {
    expect(parseValue(' en ')).toEqual({ value: 'en' });
    expect(parseValue('')).toEqual({ value: null });
    expect(parseValue('["a"')).toHaveProperty('error');
  });
  it('combines several changes', () => {
    const d = (target: string, field: string, value: unknown) =>
      ({ target, field, value, label: '' }) as Parameters<typeof toChanges>[0][number];
    expect(
      toChanges([
        d('W1', 'attr:a', 1),
        d('W1', 'attr:b.c', 2),
        d('W1', 'channel', false),
        d('W2', 'activity', 'WA'),
        d('task', 'attr:x', null),
      ]),
    ).toEqual({
      workers: {
        W1: { attributes: { a: 1, 'b.c': 2 }, channelAvailable: false },
        W2: { activitySid: 'WA' },
      },
      task: { attributes: { x: null } },
    });
  });
  it('words a fix with several parts, and sends exactly that fix', () => {
    const report = reportFor('noSkillMatch');
    const fix = {
      workerSid: workerSid('ben'),
      workerName: 'ben',
      change: {
        attributes: { skills: ['support', 'billing'], level: 5 },
        activitySid: 'WA_av',
        channelAvailable: true,
        capacity: 2,
      },
    };
    const drafts = fixToDrafts(fix, report);
    expect(fixText(drafts, 'ben')).toBe(
      'ben: add "billing" to skills, and set level to 5, and go Available, and accept chat tasks, and raise chat capacity to 2',
    );
    expect(toChanges(drafts)).toEqual({ workers: { [fix.workerSid]: fix.change } });
  });
  it('finds no difference between equal reports', () =>
    expect(differences(reportFor('backlog'), reportFor('backlog'))).toEqual([]));
});
