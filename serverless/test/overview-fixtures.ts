import { SCENARIOS, type ScenarioKey } from '../../scripts/lib/demo-plan';
import type { OverviewData } from '../src/data';
import { dataFor } from './fixtures';

/** All five demo tasks waiting at once, as in the seeded workspace. */
export function demoOverview(keys: ScenarioKey[] = SCENARIOS.map((s) => s.key)): OverviewData {
  const all = keys.map((k) => dataFor(k));
  const first = all[0]!;
  const channels: OverviewData['channels'] = {};
  for (const d of all) {
    for (const [sid, c] of Object.entries(d.workerChannels)) {
      channels[sid] = { ...channels[sid], ...(c ? { [d.task.channel]: c } : {}) };
    }
  }
  return {
    queues: first.queues,
    activities: first.activities,
    workers: first.workers,
    workflows: {
      WW1: {
        friendlyName: 'Demo routing',
        configuration: JSON.stringify(first.workflow.configuration),
      },
    },
    tasks: all.map((d) => ({ ...d.task, workflowSid: 'WW1' })),
    hasMore: false,
    channels,
  };
}
