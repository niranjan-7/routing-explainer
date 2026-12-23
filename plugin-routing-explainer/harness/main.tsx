/**
 * Browser harness: renders the real ExplainerView with Paste, against a fake Api that serves
 * reports built by the real report builder from the seeded demo plan. Not part of the plugin.
 */
import * as React from 'react';
import { render } from 'react-dom';
import { Theme } from '@twilio-paste/core/theme';
import type { ScenarioKey } from '../../scripts/lib/demo-plan';
import { suggest } from '../../serverless/src/suggest';
import { buildTimeline } from '../../serverless/src/timeline';
import { whatIf } from '../../serverless/src/whatif';
import { workflowMap } from '../../serverless/src/map';
import { gaps } from '../../serverless/src/gaps';
import { tryPast } from '../../serverless/src/trypast';
import { tryWorkflow } from '../../serverless/src/tryworkflow';
import { demoOverview } from '../../serverless/test/overview-fixtures';
import { dataFor } from '../../serverless/test/fixtures';
import { buildHistory, readStory } from '../../serverless/src/history';
import { ACCEPTED, SKILLED, TASK } from '../../serverless/test/history-fixtures';
import { ApiError, type Api } from '../src/api';
import { selectTask } from '../src/selection';
import { ExplainerView } from '../src/views/ExplainerView';
import type { LintReport, OverviewResponse, RoutingReport } from '../src/types';

let all: Record<string, RoutingReport> = {};
let keys: string[] = [];
const sidOf = (key: string) => 'WT' + keys.indexOf(key).toString(16).padStart(2, '0').repeat(16);
const bySid = () => new Map(keys.map((k) => [sidOf(k), all[k]!]));

const api: Api = {
  pendingTasks: async () => ({
    generatedAt: new Date().toISOString(),
    hasMore: false,
    tasks: Object.entries(all).map(([key, r]) => ({
      sid: sidOf(key),
      channel: r.task.channel,
      queueName: r.task.queueName,
      ageSeconds: r.task.ageSeconds,
      priority: r.task.priority,
      status: r.task.assignmentStatus,
    })),
  }),
  report: async (sid) => {
    await new Promise((r) => setTimeout(r, 200));
    const r = bySid().get(sid);
    if (!r) throw new ApiError('unknown', 'task_not_found', 422);
    return r;
  },
  timeline: async (sid) => {
    if (sid === TASK) return { generatedAt: '', note: null, events: buildTimeline(ACCEPTED) };
    const r = bySid().get(sid) ?? Object.values(all)[0]!;
    const t0 = Date.parse('2026-12-04T10:00:00Z');
    const at = (s: number) => new Date(t0 + s * 1000).toISOString();
    return {
      generatedAt: new Date().toISOString(),
      note: null,
      events: [
        { at: at(0), eventType: 'task.created', label: 'Task created', tone: 'info' },
        {
          at: at(1),
          eventType: 'task-queue.entered',
          label: `Entered queue ${r.task.queueName ?? ''}`.trim(),
          tone: 'info',
        },
        {
          at: at(120),
          eventType: 'reservation.timeout',
          label: 'Reservation timed out',
          tone: 'bad',
        },
      ],
    };
  },
  lint: async () => (await fetch('lint.json')).json() as Promise<LintReport>,
  overview: async () => {
    const o = (await (await fetch('overview.json')).json()) as OverviewResponse;
    return { ...o, tasks: o.tasks.map((t) => ({ ...t, sid: sidOf(t.sid.replace('WT_', '')) })) };
  },
  suggest: async (sid) => {
    const data = dataFor(sid.replace('WT_', '') as ScenarioKey);
    for (const w of data.workers)
      data.workerChannels[w.sid] ??= { assigned: 0, configured: 1, available: true };
    return suggest(data);
  },
  finished: async () => ({
    generatedAt: '',
    tasks: [
      {
        sid: TASK,
        endedAt: '2026-12-20T10:05:00.000Z',
        outcome: 'completed',
        reason: null,
        channel: 'chat',
        queueName: 'Support',
        workflowName: 'Main',
      },
    ],
  }),
  history: async () =>
    buildHistory(
      readStory(TASK, ACCEPTED),
      ['ann', 'ben', 'dan'].map((n) => ({
        sid: `WK_${n}`,
        friendlyName: n,
        attributes: SKILLED,
        activitySid: 'WA_on',
        activityName: 'Available',
        available: true,
        deleted: n === 'dan',
        activityEvidence: 'recorded',
        attributesEvidence: n === 'dan' ? 'guess' : 'recorded',
      })),
    ),
  whatIf: async (sid, changes) => {
    const data = dataFor(sid.replace('WT_', '') as ScenarioKey);
    // The Function would look these up; here everyone not in the fixture has room for one task.
    for (const w of data.workers)
      data.workerChannels[w.sid] ??= { assigned: 0, configured: 1, available: true };
    return whatIf(data, changes);
  },
  workflows: async () => {
    const d = demoOverview();
    return {
      generatedAt: '',
      workflows: Object.entries(d.workflows).map(([sid, w]) => ({ sid, ...w })),
      queues: d.queues,
    };
  },
  tryWorkflow: async (workflowSid, configuration) => {
    const d = demoOverview();
    for (const w of d.workers)
      d.channels[w.sid] ??= { chat: { assigned: 0, configured: 1, available: true } };
    const r = tryWorkflow(d, { workflowSid, configuration });
    return { ...r, tasks: r.tasks.map((t) => ({ ...t, sid: sidOf(t.sid.replace('WT_', '')) })) };
  },
  map: async (sid) => workflowMap(demoOverview(), sid),
  gaps: async (days) => {
    const d = demoOverview();
    const tasks = Array.from({ length: days * 40 }, (_x, i) => {
      const t = d.tasks[[0, 1, 2, 2, 3, 4, 2][i % 7]!]!;
      return { sid: `WT_${i}`, createdMs: -i, attributes: t.attributes, workflowSid: 'WW1' };
    });
    const canceled = new Set(tasks.filter((_t, i) => i % 3 === 0).map((t) => t.sid));
    const workflows = [{ sid: 'WW1', ...d.workflows.WW1! }];
    const r = gaps({ ...d, workflows, tasks, canceled, complete: true }, days);
    return { ...r, groups: r.groups.map((g) => ({ ...g, exampleSid: TASK })) };
  },
  tryPast: async (workflowSid, configuration, days) => {
    const d = demoOverview();
    // Sample history: the demo tasks again and again.
    const tasks = Array.from({ length: days * 40 }, (_x, i) => {
      const t = d.tasks[[0, 1, 2, 2, 3, 4, 2][i % 7]!]!;
      return { sid: `WT_${i}`, createdMs: -i, attributes: t.attributes };
    });
    const workflow = { sid: workflowSid, ...d.workflows[workflowSid]! };
    const r = tryPast(
      { ...d, workflow, tasks, complete: true },
      { workflowSid, configuration },
      days,
    );
    return { ...r, groups: r.groups.map((g) => ({ ...g, exampleSid: TASK })) };
  },
  verify: async () => {
    throw new Error('Verify needs a live TaskRouter workspace; not available in the harness.');
  },
};

async function main() {
  all = (await (await fetch('reports.json')).json()) as Record<string, RoutingReport>;
  keys = Object.keys(all);
  const wanted = new URLSearchParams(location.search).get('task');
  if (wanted && all[wanted]) selectTask(sidOf(wanted));
  render(
    <Theme.Provider theme="default">
      <ExplainerView api={api} />
    </Theme.Provider>,
    document.getElementById('root'),
  );
}
void main();
