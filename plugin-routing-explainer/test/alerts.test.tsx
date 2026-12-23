import * as React from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { overview } from '../../serverless/src/overview';
import { demoOverview } from '../../serverless/test/overview-fixtures';
import {
  alertFor,
  createCheck,
  readSettings,
  saveSettings,
  startAlerts,
  type StuckAlert,
} from '../src/alerts';
import { selectStuckTasks } from '../src/selection';
import type { OverviewTask } from '../src/types';
import { ExplainerView } from '../src/views/ExplainerView';
import { fakeApi, renderWithTheme } from './helpers';

const demo = overview(demoOverview()); // five tasks, each 5 minutes old
const list = (tasks: OverviewTask[], hasMore = false) => ({ generatedAt: '', tasks, hasMore });
const setup = (tasks = demo.tasks, over = {}) => {
  const shown: StuckAlert[] = [];
  const api = fakeApi({
    pendingTasks: jest.fn().mockImplementation(async () => list(tasks)),
    overview: jest.fn().mockImplementation(async () => list(tasks)),
    ...over,
  });
  return { api, shown, show: (a: StuckAlert) => void shown.push(a) };
};

beforeEach(() => {
  localStorage.clear();
  saveSettings({ on: true, minutes: 5 });
});

describe('createCheck', () => {
  it('reports late tasks once, with the reasons', async () => {
    const { api, shown, show } = setup();
    const check = createCheck(api, show);
    await check();
    expect(shown).toEqual([
      {
        sid: null,
        message:
          '5 tasks have waited longer than 5 minutes. Matching workers are busy: 3. No worker matches: 1. Matching workers are not available: 1.',
      },
    ]);
    await check();
    expect(shown).toHaveLength(1);
    expect(api.overview).toHaveBeenCalledTimes(1); // the regular check stays one small request
  });

  it('names the queue and reason when it is one task', async () => {
    const { api, shown, show } = setup(demo.tasks.slice(0, 1));
    await createCheck(api, show)();
    expect(shown).toEqual([
      {
        sid: 'WT_noSkillMatch',
        message: 'A task has waited 5m 00s in Billing. No worker matches.',
      },
    ]);
  });

  it('reports only what is new, and a task again if it came back', async () => {
    let now = demo.tasks.slice(0, 1);
    const { api, shown, show } = setup([], {
      pendingTasks: async () => list(now),
      overview: async () => list(now),
    });
    const check = createCheck(api, show);
    await check();
    now = demo.tasks.slice(0, 2);
    await check();
    expect(shown[1]!.sid).toBe('WT_allOffline');
    now = [];
    await check();
    now = demo.tasks.slice(0, 1);
    await check();
    expect(shown.map((s) => s.sid)).toEqual([
      'WT_noSkillMatch',
      'WT_allOffline',
      'WT_noSkillMatch',
    ]);
  });

  it('stays quiet below the limit, when off, and for tasks being offered or just taken', async () => {
    const reserved = demo.tasks.map((t) => ({ ...t, status: 'reserved' }));
    const offered = demo.tasks.map((t) => ({ ...t, cause: 'being_offered' as const }));
    const quiet = [
      setup(reserved),
      setup(demo.tasks, { overview: async () => list(offered) }),
      setup(demo.tasks, { overview: async () => list([]) }),
    ];
    for (const { api, shown, show } of quiet) {
      await createCheck(api, show)();
      expect(shown).toEqual([]);
    }
    for (const settings of [
      { on: true, minutes: 10 },
      { on: false, minutes: 2 },
    ]) {
      saveSettings(settings);
      const { api, shown, show } = setup();
      await createCheck(api, show)();
      expect(shown).toEqual([]);
      expect(api.pendingTasks).toHaveBeenCalledTimes(settings.on ? 1 : 0);
    }
  });

  it('still reports when the reasons cannot be read, or there are more tasks than listed', async () => {
    const { api, shown, show } = setup(demo.tasks, {
      // As the real list: without the reasons.
      pendingTasks: async () =>
        list(demo.tasks.map(({ cause: _, ...t }) => t) as OverviewTask[], true),
      overview: async () => Promise.reject(new Error('slow')),
    });
    await createCheck(api, show)();
    expect(shown[0]!.message).toBe('At least 5 tasks have waited longer than 5 minutes.');
  });

  it('works without a queue name', () => {
    const t = { ...demo.tasks[0]!, queueName: null };
    expect(alertFor([t], 5, false).message).toBe('A task has waited 5m 00s. No worker matches.');
  });
});

describe('startAlerts', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const wait = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  it('checks every two minutes, sooner after a change, and not after stopping', async () => {
    const { api, show } = setup([]);
    const calls = () => (api.pendingTasks as jest.Mock).mock.calls.length;
    const stop = startAlerts(api, show);
    await wait(15_000);
    expect(calls()).toBe(1);
    await wait(119_000);
    expect(calls()).toBe(1);
    await wait(1_000);
    expect(calls()).toBe(2);
    saveSettings({ on: true, minutes: 2 });
    await wait(1_000);
    expect(calls()).toBe(3);
    stop();
    saveSettings({ on: true, minutes: 5 });
    await wait(600_000);
    expect(calls()).toBe(3);
  });

  it('asks less often while the service fails, at most every 16 minutes, and recovers', async () => {
    const pendingTasks = jest.fn().mockRejectedValue(new Error('down'));
    const { api, show } = setup([], { pendingTasks });
    const stop = startAlerts(api, show);
    await wait(15_000);
    for (const minutes of [4, 8, 16, 16]) {
      const before = pendingTasks.mock.calls.length;
      await wait(minutes * 60_000 - 1);
      expect(pendingTasks).toHaveBeenCalledTimes(before);
      await wait(1);
      expect(pendingTasks).toHaveBeenCalledTimes(before + 1);
    }
    pendingTasks.mockResolvedValue(list([]));
    await wait(16 * 60_000);
    const before = pendingTasks.mock.calls.length;
    await wait(2 * 60_000);
    expect(pendingTasks).toHaveBeenCalledTimes(before + 1);
    stop();
  });
});

describe('settings', () => {
  it('are kept, and fall back to the default if storage holds nonsense', () => {
    saveSettings({ on: false, minutes: 30 });
    expect(readSettings()).toEqual({ on: false, minutes: 30 });
    for (const bad of ['{oops', 'null', '{"on":1,"minutes":5}', '{"on":true,"minutes":0}']) {
      localStorage.setItem('routing-explainer-alerts', bad);
      expect(readSettings()).toEqual({ on: true, minutes: 10 });
    }
  });

  it('can be changed on the Stuck tasks tab, which an alert opens with fresh data', async () => {
    const { api } = setup();
    renderWithTheme(<ExplainerView api={api} />);
    act(() => selectStuckTasks());
    await screen.findByTestId('overview');
    fireEvent.change(screen.getByLabelText('Alert me after'), { target: { value: '30' } });
    fireEvent.click(screen.getByLabelText(/Tell me in Flex/));
    expect(readSettings()).toEqual({ on: false, minutes: 30 });
    expect(screen.getByLabelText('Alert me after')).toBeDisabled();
    act(() => selectStuckTasks());
    await screen.findByTestId('overview');
    expect(api.overview).toHaveBeenCalledTimes(2);
  });
});
