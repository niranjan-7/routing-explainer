/**
 * Proves "try a change" on live TaskRouter: predicts where tasks go after an edit to the demo
 * workflow, saves the same edit for real, and compares with the queue TaskRouter itself picks.
 * Puts the workflow back and deletes the tasks it made. Only touches the seeded demo workflow.
 *
 *   npm run check:workflow -w scripts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchOverviewData } from '../serverless/src/fetch';
import { workflowMap } from '../serverless/src/map';
import { fetchPast, follower } from '../serverless/src/trypast';
import { tryCandidates, tryWorkflow, type Trial } from '../serverless/src/tryworkflow';
import type { WorkflowConfiguration } from './lib/demo-plan';
import { SHARED_PREFIX, type SeedState } from './lib/seeder';
import { createClient } from './lib/twilio-api';

const FILE = join(__dirname, '.seed-state.json');
const state = JSON.parse(readFileSync(FILE, 'utf8')) as SeedState;
const save = () => writeFileSync(FILE, JSON.stringify(state, null, 2));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Nobody can take these before or after the edit, so they stay in the queue they were sent to. */
const TASKS: Record<string, Record<string, unknown>> = {
  billing: { required_skill: 'billing', language: 'en' },
  billingGold: { required_skill: 'billing', customer_tier: 'gold' },
  french: { language: 'fr' },
  german: { language: 'de' },
  escalated: { required_skill: 'nothing', language: 'de', escalate: true },
};

async function main(): Promise<void> {
  const client = createClient(process.env);
  const ws = client.taskrouter.v1.workspaces(state.workspaceSid);
  const workflow = await ws.workflows(state.workflowSid).fetch();
  if (state.shared && !workflow.friendlyName.startsWith(SHARED_PREFIX))
    throw new Error('Refusing: the recorded workflow is not a demo workflow.');
  const original = workflow.configuration;
  const q = state.queues as Record<'billing' | 'french' | 'general' | 'vip', string>;

  const edited = JSON.parse(original) as WorkflowConfiguration;
  const [billing, language] = edited.task_routing.filters;
  if (!billing || !language) throw new Error('The demo workflow is not as the seed made it.');
  billing.expression = "required_skill == 'billing' AND customer_tier != 'gold'"; // gold falls to VIP
  billing.targets[0]!.queue = q.french; // same rule, other queue
  delete language.targets[0]!.skip_if; // the French step is no longer skipped
  language.expression = "language == 'fr'"; // German falls to the default filter
  const vip = edited.task_routing.filters[2]!;
  vip.targets.forEach((t) => (t.expression = 'worker.level >= 99')); // so that dev is not offered it
  edited.task_routing.default_filter = { queue: q.billing };
  edited.task_routing.filters.unshift({
    filter_friendly_name: 'Escalated',
    expression: 'escalate == true',
    targets: [{ queue: q.vip, expression: 'worker.level >= 99', timeout: 3600 }],
  });
  const trial: Trial = { workflowSid: workflow.sid, configuration: JSON.stringify(edited) };

  const made: Record<string, string> = {};
  const create = async (key: string) => {
    const t = await ws.tasks.create({
      workflowSid: workflow.sid,
      taskChannel: 'chat',
      timeout: 900,
      attributes: JSON.stringify({ ...TASKS[key], demo_seed: `${SHARED_PREFIX}try` }),
    });
    const name = `try_${key}_${Object.keys(made).length}`;
    made[name] = t.sid;
    state.tasks[name] = t.sid; // so that teardown finds it if this script is stopped
    save();
    return t.sid;
  };
  const queueOf = async (sid: string) =>
    (await ws.tasks(sid).fetch()).taskQueueFriendlyName ?? '(none)';

  let failed = 0;
  const check = (label: string, expected: string | null, real: string) => {
    const same = expected === real;
    if (!same) failed++;
    console.log(`${same ? 'ok  ' : 'FAIL'} ${label}: predicted ${expected}, TaskRouter ${real}`);
  };
  try {
    const keys = Object.keys(TASKS);
    const old = new Map<string, string>();
    for (const key of keys) old.set(key, await create(key));
    await sleep(5000);
    const data = await fetchOverviewData(client, state.workspaceSid, 10, {
      workflowSid: workflow.sid,
      candidates: (d) => tryCandidates(d, trial),
    });
    // The map: tasks per queue and queue members, against TaskRouter's own lists.
    const map = workflowMap(data, workflow.sid);
    const live = (await ws.tasks.list({ workflowSid: workflow.sid })).filter((t) =>
      ['pending', 'reserved'].includes(t.assignmentStatus),
    );
    for (const queueSid of new Set(Object.values(q))) {
      const { friendlyName: name } = await ws.taskQueues(queueSid).fetch();
      const steps = map.filters.flatMap((f) => f.steps).filter((s) => s.queueName === name);
      if (steps.length === 0) continue; // a queue of the other demo workflow
      const [members, free] = await Promise.all([
        ws.workers.list({ taskQueueSid: queueSid }),
        ws.workers.list({ taskQueueSid: queueSid, available: 'true' }),
      ]);
      const ours = [
        steps.reduce((n, s) => n + s.waiting, 0),
        steps[0]?.workers,
        steps[0]?.availableWorkers,
      ];
      const theirs = [
        live.filter((t) => t.taskQueueSid === queueSid).length,
        members.length,
        free.length,
      ];
      check(`map, ${name}: waiting/workers/available`, ours.join('/'), theirs.join('/'));
    }
    const result = tryWorkflow(data, trial);
    const predicted = (key: string) => {
      const t = result.tasks.find((x) => x.sid === old.get(key));
      if (!t) throw new Error(`Task ${key} is not waiting.`);
      return t;
    };
    for (const key of keys)
      check(`saved rules, ${key}`, predicted(key).before.queueName, await queueOf(old.get(key)!));

    await ws.workflows(workflow.sid).update({ configuration: trial.configuration });
    const fresh = new Map<string, string>();
    for (const key of keys) fresh.set(key, await create(key));
    await sleep(5000);
    for (const key of keys)
      check(`edited rules, ${key}`, predicted(key).after.queueName, await queueOf(fresh.get(key)!));

    // Past tasks: the first step TaskRouter recorded for each, against the rules of that moment.
    // Older `rxdemo_try` tasks are left out: they may have come in under either version.
    const mine = [...old.values(), ...fresh.values()];
    const read = () =>
      Promise.all([
        fetchPast(client, state.workspaceSid, workflow.sid, 29, new Date()),
        ws.events.list({
          eventType: 'workflow.target-matched',
          workflowSid: workflow.sid,
          startDate: new Date(Date.now() - 29 * 86_400_000),
          limit: 1000,
          pageSize: 1000,
        }),
      ]);
    // New events can take a while to appear.
    let [past, matched] = await read();
    const missing = () =>
      mine.filter(
        (sid) =>
          !past.tasks.some((t) => t.sid === sid) ||
          !matched.some((e) => (e.eventData as Record<string, string>).task_sid === sid),
      ).length;
    for (let i = 0; i < 8 && missing(); i++) {
      console.log(`${missing()} of our tasks are not in the events yet`);
      await sleep(4000);
      [past, matched] = await read();
    }
    const recorded = new Map<string, string>(); // oldest first, so the first one stays
    for (const e of matched) {
      const d = e.eventData as Record<string, string>;
      const filter = d.workflow_filter_name === 'default_rule' ? 'default' : d.workflow_filter_name;
      if (d.task_sid && !recorded.has(d.task_sid))
        recorded.set(d.task_sid, `${filter} > ${d.task_queue_name}`);
    }
    const underSaved = follower(past, original);
    const underEdited = follower(past, trial.configuration);
    let compared = 0;
    for (const t of past.tasks) {
      const isNew = [...fresh.values()].includes(t.sid);
      if (!mine.includes(t.sid) && t.attributes.demo_seed === `${SHARED_PREFIX}try`) continue;
      const { route } = (isNew ? underEdited : underSaved)(t.attributes);
      const expected = `${route.isDefault ? 'default' : route.filterName} > ${route.steps[0]?.queueName}`;
      compared++;
      if (recorded.get(t.sid) !== expected)
        check(`past task ${t.sid.slice(-6)}`, expected, recorded.get(t.sid) ?? '(no record)');
    }
    console.log(`${compared} past tasks compared with their recorded first step.`);
    if (missing()) failed++;

    // What happens to tasks that were already waiting? The docs say nothing, unless asked.
    for (const key of keys)
      check(
        `already waiting, ${key}`,
        predicted(key).before.queueName,
        await queueOf(old.get(key)!),
      );
    // Asked for together with a real change: saving identical rules again moves nothing.
    await ws.workflows(workflow.sid).update({ configuration: original });
    await ws
      .workflows(workflow.sid)
      .update({ configuration: trial.configuration, reEvaluateTasks: 'true' });
    let moved = 0;
    for (let i = 0; i < 6 && moved < keys.length; i++) {
      await sleep(5000);
      const now = await Promise.all(keys.map((key) => queueOf(old.get(key)!)));
      moved = keys.filter((key, k) => now[k] === predicted(key).after.queueName).length;
      console.log(`re-evaluated, after ${(i + 1) * 5} s: ${moved}/${keys.length} moved`);
    }
    if (moved < keys.length) failed++;
  } finally {
    const back = await ws.workflows(workflow.sid).update({ configuration: original });
    const restored =
      JSON.stringify(JSON.parse(back.configuration)) === JSON.stringify(JSON.parse(original));
    console.log(restored ? 'The workflow is back as before.' : 'WARNING: workflow not restored!');
    if (!restored) process.exitCode = 1;
    for (const [name, sid] of Object.entries(made)) {
      await ws.tasks(sid).remove();
      delete state.tasks[name];
      save();
    }
    console.log(`Deleted the ${Object.keys(made).length} tasks this script made.`);
  }
  if (failed) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error((e as Error).message);
  process.exit(1);
});
