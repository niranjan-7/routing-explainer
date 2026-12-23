import { useEffect, useState } from 'react';
import type { Api } from './api';
import { formatDuration } from './format';
import { CAUSES } from './overview';
import type { OverviewTask, PendingTask } from './types';

/**
 * Tells a supervisor in Flex when tasks have waited too long. Runs in the browser while Flex is open:
 * nothing is stored on a server and nothing is sent anywhere. The regular check is one small request;
 * the reasons are only read when there is something new to report.
 */

export interface AlertSettings {
  on: boolean;
  /** Alert when a task is older than this. */
  minutes: number;
}
export const MINUTES = [2, 5, 10, 15, 30, 60, 120, 240];
const DEFAULT: AlertSettings = { on: true, minutes: 10 };
const KEY = 'routing-explainer-alerts';
const listeners = new Set<() => void>();

/** Kept per browser. Storage can be blocked or hold anything, so nothing here may throw. */
export function readSettings(): AlertSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<AlertSettings> | null;
    if (typeof saved?.on === 'boolean' && MINUTES.includes(saved.minutes as number))
      return { on: saved.on, minutes: saved.minutes as number };
  } catch {
    // use the default
  }
  return DEFAULT;
}

let current = readSettings();

export function saveSettings(next: AlertSettings): void {
  current = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // applies until Flex is reloaded
  }
  listeners.forEach((l) => l());
}

export function useAlertSettings(): AlertSettings {
  const [value, setValue] = useState(current);
  useEffect(() => {
    const l = () => setValue(current);
    listeners.add(l);
    l();
    return () => {
      listeners.delete(l);
    };
  }, []);
  return value;
}

export interface StuckAlert {
  message: string;
  /** The task, if the alert is about only one. */
  sid: string | null;
}

/** `tasks` have a cause only if the reasons could be read. */
export function alertFor(
  tasks: (PendingTask & Partial<Pick<OverviewTask, 'cause'>>)[],
  minutes: number,
  atLeast: boolean,
): StuckAlert {
  const [first] = tasks;
  const title = (cause: OverviewTask['cause']) => CAUSES.find((c) => c.cause === cause)?.title;
  if (tasks.length === 1 && first && !atLeast) {
    const where = first.queueName ? ` in ${first.queueName}` : '';
    const why = first.cause ? ` ${title(first.cause)}.` : '';
    return {
      message: `A task has waited ${formatDuration(first.ageSeconds)}${where}.${why}`,
      sid: first.sid,
    };
  }
  const causes = CAUSES.map((c) => ({
    title: c.title,
    count: tasks.filter((t) => t.cause === c.cause).length,
  }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((c) => ` ${c.title}: ${c.count}.`);
  return {
    message: `${atLeast ? 'At least ' : ''}${tasks.length} tasks have waited longer than ${minutes} minutes.${causes.join('')}`,
    sid: null,
  };
}

/** One check. Remembers what it has reported, so each task is reported once. */
export function createCheck(api: Api, show: (alert: StuckAlert) => void): () => Promise<void> {
  let reported = new Set<string>();
  return async () => {
    const { on, minutes } = current;
    if (!on) return;
    const list = await api.pendingTasks();
    reported = new Set(list.tasks.map((t) => t.sid).filter((sid) => reported.has(sid)));
    const late = list.tasks.filter((t) => t.status === 'pending' && t.ageSeconds >= minutes * 60);
    const fresh = late.filter((t) => !reported.has(t.sid));
    if (fresh.length === 0) return;
    let tasks: Parameters<typeof alertFor>[0] = fresh;
    try {
      const reasons = await api.overview();
      const known = new Map(reasons.tasks.map((t) => [t.sid, t]));
      // Taken or offered in the meantime. Beyond the overview's own limit we just don't know.
      tasks = fresh.flatMap((t) => {
        const now = known.get(t.sid);
        if (now) return now.cause === 'being_offered' ? [] : [now];
        return reasons.hasMore ? [t] : [];
      });
    } catch {
      // An alert without the reason is better than none.
    }
    if (tasks.length === 0 || !current.on) return;
    tasks.forEach((t) => reported.add(t.sid));
    // The list holds the oldest 50, so if all of them are late there can be more.
    show(alertFor(tasks, minutes, list.hasMore && late.length === list.tasks.length));
  };
}

const EVERY_MS = 2 * 60_000;
const FIRST_MS = 15_000; // let Flex finish loading
const MAX_WAIT_MS = 16 * 60_000;

/** Checks until stopped, less often while the service cannot be reached. */
export function startAlerts(api: Api, show: (alert: StuckAlert) => void): () => void {
  const check = createCheck(api, show);
  let timer: ReturnType<typeof setTimeout>;
  let failures = 0;
  let running = false;
  let stopped = false;
  const plan = (ms: number) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => void run(), ms);
  };
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await check();
      failures = 0;
    } catch {
      failures++;
    }
    running = false;
    plan(Math.min(EVERY_MS * 2 ** failures, MAX_WAIT_MS));
  };
  const changed = () => plan(1000); // a new limit should show its effect soon
  listeners.add(changed);
  plan(FIRST_MS);
  return () => {
    stopped = true;
    listeners.delete(changed);
    clearTimeout(timer);
  };
}
