/**
 * Proves "what if" on live TaskRouter: predicts a change to one demo worker, makes the same change
 * for real, compares the two reports, and puts the worker back. Only touches the seeded worker
 * `cara`, who stays in an unavailable activity throughout, so no task is offered to anyone.
 *
 *   npm run check:whatif -w scripts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchRoutingData } from '../serverless/src/fetch';
import { buildReport } from '../serverless/src/report';
import type { RoutingReport, WhatIfChanges } from '../serverless/src/types';
import { whatIf, whatIfCandidates } from '../serverless/src/whatif';
import { SHARED_PREFIX, type SeedState } from './lib/seeder';
import { createClient } from './lib/twilio-api';

const state = JSON.parse(readFileSync(join(__dirname, '.seed-state.json'), 'utf8')) as SeedState;

/** What must match. Ages and the queue position move on between the two readings. */
const essence = (r: RoutingReport) => ({
  filters: r.filterTrace,
  steps: r.targetTrace.map((t) => [t.queueName, t.status, t.skipIfResult]),
  workers: r.workers,
  matching: r.queues.map((q) => [q.name, q.matchingWorkers, q.availableMatchingWorkers]),
});

async function main(): Promise<void> {
  const client = createClient(process.env);
  const ws = client.taskrouter.v1.workspaces(state.workspaceSid);
  const all = await ws.workers.list();
  const cara = all.find((w) => w.friendlyName === `${SHARED_PREFIX}cara`);
  if (!cara || !JSON.stringify(state).includes(cara.sid))
    throw new Error('Refusing: the demo worker cara was not created by the seed.');
  const activities = await ws.activities.list();
  const other = activities.find((a) => !a.available && a.sid !== cara.activitySid);
  if (cara.available || !other) throw new Error('Refusing: cara must be unavailable.');

  const attributes = JSON.parse(cara.attributes) as Record<string, unknown>;
  const skills = ['sales', 'billing', 'claims', 'support'];
  const languages = ['es', 'de', 'ja'];
  const changes: WhatIfChanges = {
    workers: { [cara.sid]: { attributes: { skills, languages }, activitySid: other.sid } },
  };

  // Only tasks that still exist: demo tasks expire after a day.
  const waiting = new Set(
    (await ws.tasks.list({ assignmentStatus: ['pending'] })).map((t) => t.sid),
  );
  const tasks = Object.entries(state.tasks).filter(([, sid]) => waiting.has(sid));
  const read = (sid: string) =>
    fetchRoutingData(client, state.workspaceSid, sid, 10, {
      candidates: (d) => whatIfCandidates(d, changes),
    });

  const predicted = new Map<string, ReturnType<typeof whatIf>>();
  for (const [key, sid] of tasks) predicted.set(key, whatIf(await read(sid), changes));

  let failed = 0;
  try {
    await ws.workers(cara.sid).update({
      attributes: JSON.stringify({ ...attributes, skills, languages }),
      activitySid: other.sid,
    });
    for (const [key, sid] of tasks) {
      const real = essence(buildReport(await read(sid)));
      const p = predicted.get(key) as ReturnType<typeof whatIf>;
      const same = JSON.stringify(essence(p.after)) === JSON.stringify(real);
      const moved = JSON.stringify(essence(p.before)) !== JSON.stringify(essence(p.after));
      if (!same) failed++;
      console.log(`${same ? 'ok  ' : 'FAIL'} ${key}${moved ? '' : ' (change has no effect here)'}`);
    }
  } finally {
    const back = await ws
      .workers(cara.sid)
      .update({ attributes: cara.attributes, activitySid: cara.activitySid });
    const restored = back.attributes === cara.attributes && back.activitySid === cara.activitySid;
    console.log(restored ? 'cara is back as before.' : 'WARNING: cara was not restored!');
    if (!restored) process.exitCode = 1;
  }
  console.log(`${tasks.length - failed}/${tasks.length} predictions match the real report.`);
  if (failed || tasks.length === 0) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error((e as Error).message);
  process.exit(1);
});
