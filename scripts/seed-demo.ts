/**
 * Creates (or tears down) a SEPARATE demo TaskRouter workspace with five tasks, each stuck
 * for a different reason. It never touches an existing workspace: teardown only acts on the
 * workspace recorded in scripts/.seed-state.json, after re-checking its SID and name.
 *
 *   npm run seed -w scripts            # create (needs serverless/.env)
 *   npm run seed:dry-run -w scripts    # print the plan, no credentials, no API calls
 *   npm run seed -w scripts -- --into-workspace=WS...   # Flex account: add to its one workspace
 *   npm run teardown -w scripts        # delete what this script created
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BACKLOG,
  buildWorkflowConfiguration,
  FILLERS,
  QUEUES,
  SCENARIOS,
  WORKERS,
  type QueueKey,
} from './lib/demo-plan';
import { seed, teardown, TeardownRefused, type SeedState } from './lib/seeder';
import { createTwilioApi } from './lib/twilio-api';

const STATE_FILE = join(__dirname, '.seed-state.json');
const log = (m: string) => console.log(m);

function dryRun(): void {
  const fake = Object.fromEntries(
    (Object.keys(QUEUES) as QueueKey[]).map((k) => [k, `TQ_${k}`]),
  ) as Record<QueueKey, string>;
  log('DRY RUN: no Twilio calls will be made.\n');
  log('Workers:');
  for (const w of WORKERS) {
    log(
      `  ${w.name}: ${w.activity}, skills=${w.skills}, languages=${w.languages}, level=${w.level}`,
    );
  }
  log('\nQueues:');
  for (const q of Object.values(QUEUES)) log(`  ${q.friendlyName}: ${q.targetWorkers}`);
  log('\nWorkflow configuration:');
  log(JSON.stringify(buildWorkflowConfiguration(fake), null, 2));
  log(`\nFillers (accepted to fill capacity): ${FILLERS.map((f) => f.key).join(', ')}`);
  log(`Backlog (queued ahead): ${BACKLOG.map((b) => b.key).join(', ')}`);
  log('\nScenarios:');
  for (const s of SCENARIOS) log(`  ${s.key} [${s.channel}]: ${s.expectedVerdict}`);
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const known = new Set(['--dry-run', '--teardown']);
  const into = [...args]
    .map((a) => /^--into-workspace=(WS[0-9a-f]{32})$/.exec(a)?.[1])
    .find(Boolean);
  for (const a of args) {
    if (!known.has(a) && !(into && a.endsWith(into))) {
      throw new Error(`Unknown flag ${a}. Use --dry-run, --teardown or --into-workspace=WS...`);
    }
  }

  if (args.has('--dry-run')) return dryRun();

  const api = createTwilioApi(process.env);

  if (args.has('--teardown')) {
    if (!existsSync(STATE_FILE)) {
      log('Nothing to tear down: no scripts/.seed-state.json (this script has created nothing).');
      return;
    }
    const state = JSON.parse(readFileSync(STATE_FILE, 'utf8')) as SeedState;
    const outcome = await teardown(api, state, log);
    unlinkSync(STATE_FILE);
    log(
      outcome === 'deleted'
        ? `Deleted ${state.shared ? 'the demo items in' : 'workspace'} ${state.workspaceSid}.`
        : 'Workspace was already gone.',
    );
    return;
  }

  if (existsSync(STATE_FILE)) {
    throw new Error('scripts/.seed-state.json already exists. Run --teardown first.');
  }
  try {
    const state = await seed(api, { log, intoWorkspaceSid: into });
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    log(`\nDone. Workspace ${state.workspaceSid} (${state.friendlyName}).`);
    log(`State saved to scripts/.seed-state.json. Tear down with: npm run teardown -w scripts`);
  } catch (err) {
    // Save what was created so --teardown can clean up a partial seed.
    const partial = (err as { seedState?: SeedState }).seedState;
    if (partial) {
      writeFileSync(STATE_FILE, JSON.stringify(partial, null, 2));
      log('Seeding failed part-way. Partial state saved; run --teardown to clean up.');
    }
    throw err;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof TeardownRefused ? `REFUSED: ${err.message}` : err);
  process.exit(1);
});
