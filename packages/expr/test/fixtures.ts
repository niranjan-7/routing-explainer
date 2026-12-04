import type { EvalContext } from '../src';

export const task = {
  type: 'ticket',
  language: 'en',
  required: 'es',
  priority: 5,
  vip: true,
  customer: { tier: 'Gold', ids: [10, 20, 30] },
  tags: ['urgent', 'billing'],
  title: 'Refund for order 42',
};

export const worker = {
  sid: 'WK1',
  friendly_name: 'Ann',
  activity_name: 'Available',
  skills: ['sales', 'support'],
  languages: ['en', 'es'],
  level: 3,
  score: 2.5,
  routing: { skills: ['billing'] },
  department: 'Sales Team',
};

export const taskCtx: EvalContext = { bareScope: 'task', task, worker };
export const workerCtx: EvalContext = { bareScope: 'worker', task, worker };
export const strictCtx: EvalContext = {
  bareScope: 'strict',
  task,
  worker,
  workers: { available: 2, unavailable: 0, WA123: 7 },
};
