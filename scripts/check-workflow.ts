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
