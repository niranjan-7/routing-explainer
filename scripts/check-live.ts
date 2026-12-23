/**
 * Runs the REAL Function code (report, verify, timeline) against the seeded demo workspace and
 * checks every scenario's diagnosis. Read-only. Only works on the workspace recorded in
 * scripts/.seed-state.json, after re-checking its name.
 *
 *   npm run check:live -w scripts                # all scenarios
 *   npm run check:live -w scripts -- escalation   # only the named scenarios
 *   npm run check:live -w scripts -- --probes    # also settle the behaviours the docs leave open
 *   npm run check:live -w scripts -- --lint      # only print what the workflow linter finds
 *   npm run check:live -w scripts -- --overview  # only compare the stuck-task causes
 *   npm run check:live -w scripts -- --suggest   # only re-check every suggested fix
 *   npm run check:live -w scripts -- --history   # only print what happened to finished tasks
 *   npm run check:live -w scripts -- --gaps      # only compare skill gaps with TaskRouter's filter
 *   npm run check:live -w scripts -- --save      # write the reports to plugin harness/dist
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fetchLintData,
  fetchOverviewData,
  fetchRoutingData,
  mapLimit,
} from '../serverless/src/fetch';
import { fetchGaps, gaps } from '../serverless/src/gaps';
import { fetchFinished, fetchHistory } from '../serverless/src/history-fetch';
import { handleRoutingTimeline, type HandlerDeps } from '../serverless/src/handler';
import { lint } from '../serverless/src/lint';
import { overview } from '../serverless/src/overview';
import { buildReport } from '../serverless/src/report';
import { suggest, suggestCandidates } from '../serverless/src/suggest';
import { twilioWorkerLister } from '../serverless/src/twilio-lister';
import type {
  StuckCause,
  RoutingReport,
  TimelineResponse,
  VerifyReport,
} from '../serverless/src/types';
import { verifyTask } from '../serverless/src/verify';
import { whatIf, whatIfCandidates } from '../serverless/src/whatif';
import { COMPLEX_SCENARIOS, type Expected } from './lib/complex-plan';
import { DEMO_PREFIX } from './lib/demo-plan';
import { SHARED_PREFIX, type SeedState } from './lib/seeder';
import { createClient } from './lib/twilio-api';

const STATE_FILE = join(__dirname, '.seed-state.json');
const OUT = join(__dirname, '../plugin-routing-explainer/harness/dist');

/** Same shape as the complex scenarios' expectations, for the five original tasks. */
const BASE: Record<string, Expected> = {
  noSkillMatch: { filter: 'Billing', step: 1, queue: 'Billing', near: {} },
  allOffline: {
    filter: 'Language',
    step: 2,
    queue: 'General',
    near: { fay: 'activity_unavailable' },
  },
  chatCapacityFull: {
    filter: 'default_filter',
    step: 1,
    queue: 'General',
    near: {
      ann: 'no_capacity',
      ben: 'no_capacity',
      eli: 'activity_unavailable',
      fay: 'activity_unavailable',
    },
  },
  backlog: { filter: 'VIP', step: 1, queue: 'VIP', near: { dev: 'no_capacity' } },
};

/** Why each demo task is stuck, however long it has been waiting. */
const CAUSES: Record<string, StuckCause> = {
  noSkillMatch: 'no_match',
  allOffline: 'nobody_available',
  chatCapacityFull: 'at_capacity',
  wrongChannel: 'at_capacity',
  backlog: 'at_capacity',
  escalation: 'nobody_available',
  stickyAgent: 'nobody_available', // step 1; on step 2, after an hour, jon is full
  regional: 'no_match',
  missedReservation: 'nobody_available',
  looseTypes: 'at_capacity',
};

const bare = (name: string | null | undefined) => name?.replace(SHARED_PREFIX, '');

/** Differences between a report and what the scenario was built to show. */
function problems(r: RoutingReport, e: Expected): string[] {
  const out: string[] = [];
  const want = (what: string, got: unknown, exp: unknown) => {
    if (got !== exp) out.push(`${what}: got ${String(got)}, expected ${String(exp)}`);
  };
  const i = r.currentTargetIndex;
  want('filter', r.filterTrace.find((f) => f.winner)?.friendlyName, e.filter);
  want('step', i === null ? null : i + 1, e.step);
  want('queue (ours)', i === null ? null : bare(r.targetTrace[i]?.queueName), e.queue);
  want('queue (TaskRouter)', bare(r.task.queueName), e.queue);
  want('eligible workers', r.verdict.eligibleWorkers, 0);
  if (i !== null) {
    for (const w of r.workers) {
      const codes = w.cells[i]?.reasons.map((x) => x.code) ?? [];
      want(
        `${w.friendlyName} reason`,
        codes[0],
        e.near[bare(w.friendlyName)!] ?? 'expression_failed',
      );
    }
  }
  return out.concat(r.warnings.map((w) => `warning: ${w}`));
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (!existsSync(STATE_FILE)) throw new Error('No scripts/.seed-state.json. Run the seed first.');
  const state = JSON.parse(readFileSync(STATE_FILE, 'utf8')) as SeedState;
  const client = createClient(process.env);
  const ws = client.taskrouter.v1.workspaces(state.workspaceSid);
  // Shared mode: the workspace is not ours, but the recorded workflow must be.
  const live = await (state.shared ? ws.workflows(state.workflowSid) : ws).fetch();
  const ours = state.shared
    ? live.friendlyName.startsWith(SHARED_PREFIX)
    : live.friendlyName === state.friendlyName && live.friendlyName.startsWith(DEMO_PREFIX);
  if (!ours) throw new Error(`Refusing: "${live.friendlyName}" was not created by the seed.`);

  if (args.has('--lint')) {
    const r = lint(await fetchLintData(client, state.workspaceSid));
    for (const f of r.findings) {
      const where = [f.workflow?.friendlyName, f.location].filter(Boolean).join(' > ');
      console.log(`${f.severity} (${f.certainty}) ${f.rule}: ${where}\n     ${f.message}`);
      if (f.expression) console.log(`     ${f.expression}`);
      if (f.hint) console.log(`     ${f.hint}`);
    }
    console.log(
      `${r.findings.length} findings in ${r.workflowCount} workflows, ${r.queueCount} queues, ${r.workerCount} workers, ${r.taskSampleCount} tasks.`,
    );
    return;
  }

  if (args.has('--overview')) {
    const t0 = Date.now();
    const o = overview(await fetchOverviewData(client, state.workspaceSid));
    const keys = new Map(Object.entries(state.tasks).map(([k, sid]) => [sid, k]));
    let wrong = 0;
    for (const t of o.tasks) {
      const key = keys.get(t.sid) ?? '(not a demo task)';
      const want = key === 'stickyAgent' && t.step === 2 ? 'at_capacity' : CAUSES[key];
      const ok = want === undefined || want === t.cause;
      if (!ok) wrong++;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${key}: ${t.cause}${ok ? '' : `, expected ${want}`}`);
      console.log(`     ${t.summary}`);
    }
    console.log(`${o.tasks.length} waiting tasks, ${wrong} wrong, ${Date.now() - t0} ms.`);
    if (wrong) process.exitCode = 1;
    return;
  }

  if (args.has('--history')) {
    const now = new Date();
    const { tasks } = await fetchFinished(client, state.workspaceSid, now);
    const all = await mapLimit(tasks, 5, async (t) => {
      const t0 = Date.now();
      const h = await fetchHistory(client, state.workspaceSid, t.sid, now);
      return { t, h, ms: Date.now() - t0 };
    });
    for (const { t, h, ms } of all) {
      console.log(`\n${t.sid.slice(-6)} ${t.outcome} (${ms} ms): ${h.summary}`);
      for (const s of h.steps)
        console.log(
          `   ${s.at.slice(11, 19)} ${s.reachedBy}: ${s.filterName ?? 'default'} > ${s.queueName}`,
        );
      for (const o of h.offers) console.log(`   offer ${o.workerName}: ${o.result}`);
      const by = (v: string) =>
        h.workers
          .filter((w) => w.verdict === v)
          .map((w) => `${w.friendlyName}/${w.activityEvidence[0]}${w.attributesEvidence[0]}`);
      console.log(
        `   offered [${by('offered')}] could [${by('could')}] unavailable [${by('unavailable')}] no match ${by('no_match').length}`,
      );
    }
    console.log(`${tasks.length} finished tasks.`);
    return;
  }

  if (args.has('--gaps')) {
    // Every number of workers we report, against TaskRouter's own answer to the same rule.
    const t0 = Date.now();
    const now = new Date();
    const r = gaps(await fetchGaps(client, state.workspaceSid, 29, now), 29, now);
    console.log(`read and counted in ${Date.now() - t0} ms`);
    const rules = new Map<string, number>();
    for (const s of r.groups.flatMap((g) => g.steps))
      if (s.rule) rules.set(s.rule, s.matchingWorkers);
    for (const s of r.skills)
      rules.set(`${s.attribute} ${s.op} ${JSON.stringify(s.value)}`, s.workers);
    const lister = twilioWorkerLister(client, state.workspaceSid);
    const wrong = await mapLimit([...rules], 3, async ([rule, ours]) => {
      const theirs = (await lister.list({ targetWorkersExpression: rule })).length;
      console.log(`${ours === theirs ? 'ok  ' : 'FAIL'} ${ours} vs ${theirs}  ${rule}`);
      return ours === theirs ? 0 : 1;
    });
    const { tasks, reach, leftOut, complete } = r;
    console.log(JSON.stringify({ tasks, reach, leftOut, complete }));
    for (const g of r.groups)
      console.log(`  ${g.tasks} tasks (${g.canceled} canceled), [${g.workers}], ${g.filterName}`);
    for (const s of r.skills)
      console.log(`  ${s.tasks} tasks / ${s.workers} workers: ${s.attribute} ${s.op} ${s.value}`);
    if (rules.size === 0 || wrong.includes(1)) process.exitCode = 1;
    return;
  }

  if (args.has('--suggest')) {
    const waiting = await ws.tasks.list({ assignmentStatus: ['pending'] });
    let checked = 0;
    let wrong = 0;
    for (const [key, sid] of Object.entries(state.tasks)) {
      if (!waiting.some((t) => t.sid === sid)) continue;
      const read = (candidates: typeof suggestCandidates) =>
        fetchRoutingData(client, state.workspaceSid, sid, 10, { candidates });
      const s = suggest(await read(suggestCandidates));
      console.log(`${key}: ${s.fixes.length} fixes${s.note ? ` (${s.note})` : ''}`);
      for (const f of s.fixes) {
        // A fresh reading, through the same path the "Try it" button uses.
        const changes = { workers: { [f.workerSid]: f.change } };
        const { after } = whatIf(await read((d) => whatIfCandidates(d, changes)), changes);
        const row = after.workers.find((w) => w.sid === f.workerSid);
        const ok = row?.cells[after.currentTargetIndex ?? -1]?.eligible === true;
        checked++;
        if (!ok) wrong++;
        console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${f.workerName} ${JSON.stringify(f.change)}`);
      }
    }
    console.log(`${checked} fixes checked, ${wrong} wrong.`);
    if (wrong || checked === 0) process.exitCode = 1;
    return;
  }

  const lister = twilioWorkerLister(client, state.workspaceSid);
  const deps: HandlerDeps = {
    // Local read-only check with the account's own credentials: there is no Flex user here.
    validateToken: async () => ({ valid: true, roles: ['admin'] }),
    client,
    workspaceSid: state.workspaceSid,
  };
  const only = [...args].filter((a) => !a.startsWith('--'));
  const all: [string, Expected | null][] = [
    ...Object.entries(BASE),
    ['wrongChannel', null], // reasons differ per worker; checked below
    ...COMPLEX_SCENARIOS.map((s): [string, Expected] => [s.key, s.expected]),
  ];
  const scenarios = all.filter(([k]) => only.length === 0 || only.includes(k));

  const saved: Record<
    string,
    { report: RoutingReport; verify: VerifyReport; timeline: TimelineResponse }
  > = {};
  let failures = 0;
  for (const [n, [key, expected]] of scenarios.entries()) {
    const taskSid = state.tasks[key];
    if (!taskSid) throw new Error(`Seed state has no task for ${key}`);
    const data = await fetchRoutingData(client, state.workspaceSid, taskSid);
    const report = buildReport(data);
    const verify = await verifyTask(data, lister, { probes: args.has('--probes') && n === 0 });
    const tl = await handleRoutingTimeline({ Token: 'local', taskSid }, deps);
    const timeline = tl.body as TimelineResponse;

    const bad = expected ? problems(report, expected) : [];
    if (key === 'wrongChannel') {
      const code = (name: string) =>
        report.workers.find((w) => bare(w.friendlyName) === name)?.cells[0]?.reasons[0]?.code;
      if (code('ann') !== 'channel_unavailable') bad.push(`ann reason: got ${code('ann')}`);
      if (code('ben') !== 'no_capacity') bad.push(`ben reason: got ${code('ben')}`);
    }
    if (!verify.agrees) bad.push(`verify: ${verify.summary}`);
    if (tl.status !== 200) bad.push(`timeline: HTTP ${tl.status} ${JSON.stringify(tl.body)}`);
    failures += bad.length ? 1 : 0;

    console.log(`\n${bad.length ? 'FAIL' : 'ok  '} ${key} (${report.task.ageSeconds}s old)`);
    console.log(`     ${report.verdict.summary}`);
    console.log(`     verify: ${verify.summary}`);
    for (const e of timeline.events ?? []) {
      console.log(`     ${e.at.slice(11, 19)} ${e.eventType}: ${e.label}`);
    }
    for (const b of bad) console.log(`     !! ${b}`);
    for (const p of verify.probes ?? []) {
      console.log(`     probe ${p.outcome}: ${p.label} | ${p.expression} ${p.detail ?? ''}`);
      if (p.onlyOurs.length || p.onlyTwilio.length) {
        const names = (l: { friendlyName: string }[]) => l.map((w) => w.friendlyName).join(',');
        console.log(`       ours only: ${names(p.onlyOurs)} / twilio only: ${names(p.onlyTwilio)}`);
      }
    }
    saved[key] = { report, verify, timeline };
  }
  if (args.has('--save')) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'live.json'), JSON.stringify(saved, null, 2));
    console.log('\nSaved harness/dist/live.json (git-ignored).');
  }
  console.log(`\n${scenarios.length - failures}/${scenarios.length} scenarios as expected.`);
  if (failures) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error((e as Error).message);
  process.exit(1);
});
