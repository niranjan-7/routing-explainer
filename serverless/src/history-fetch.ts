import type { Twilio } from 'twilio';
import { mapLimit, parseJsonObject } from './fetch';
import {
  buildHistory,
  jsonField,
  msOf,
  readStory,
  str,
  workerAt,
  type KnownWorker,
  type PastWorker,
  type WorkerEvidence,
} from './history';
import type { RawEvent } from './timeline';
import type {
  Evidence,
  FinishedOutcome,
  FinishedTask,
  FinishedTasksResponse,
  HistoryResponse,
} from './types';

/** TaskRouter keeps events 30 days and refuses an older StartDate. */
const RETENTION_MS = 29 * 86_400_000; // https://www.twilio.com/docs/taskrouter/api/event
const TASK_EVENTS = 500;
const PAGE = 1000;
/** A Function gets 10 seconds. Single-worker lookups stop here and the rest become guesses. */
const LOOKUP_BUDGET_MS = 5500;

export async function fetchHistory(
  client: Twilio,
  workspaceSid: string,
  taskSid: string,
  now: Date,
  concurrency = 10,
): Promise<HistoryResponse> {
  const started = Date.now();
  const ws = client.taskrouter.v1.workspaces(workspaceSid);
  const oldest = new Date(now.getTime() - RETENTION_MS);
  const [raw, activities, list] = await Promise.all([
    ws.events.list({ taskSid, startDate: oldest, pageSize: 100, limit: TASK_EVENTS }),
    ws.activities.list(),
    ws.workers.list({ pageSize: 100 }),
  ]);
  const story = readStory(taskSid, raw as RawEvent[]);
  const at = story.decidedMs;

  // Workspace-wide, so the number of requests does not grow with the number of workers. An event
  // query gets slower the more days it spans, hence only one day before.
  const second = (ms: number) => new Date(ms);
  const from = second(Math.floor(at / 1000) * 1000);
  const to = second(Math.ceil(at / 1000) * 1000);
  const dayBefore = second(Math.max(oldest.getTime(), from.getTime() - 86_400_000));
  const query = (eventType: string, range: { startDate: Date; endDate?: Date }) =>
    ws.events.list({ eventType, ...range, pageSize: PAGE, limit: PAGE }) as Promise<RawEvent[]>;
  const [activityBefore, editsBefore, activityAfter, editsAfter, deleted, created] =
    await Promise.all([
      query('worker.activity.update', { startDate: dayBefore, endDate: to }),
      query('worker.attributes.update', { startDate: dayBefore, endDate: to }),
      query('worker.activity.update', { startDate: from }),
      query('worker.attributes.update', { startDate: from }),
      query('worker.deleted', { startDate: from }),
      query('worker.created', { startDate: from }),
    ]);

  const createdLater = new Set(
    created.filter((e) => msOf(e) > at).map((e) => str(e, 'worker_sid')),
  );
  const living = list
    .filter((w) => w.dateCreated.getTime() <= at)
    .map((w): KnownWorker => ({
      sid: w.sid,
      friendlyName: w.friendlyName,
      attributes: parseJsonObject(w.attributes),
      activitySid: w.activitySid,
      deleted: false,
    }));
  const gone = deleted
    .filter((e) => msOf(e) > at && !createdLater.has(str(e, 'worker_sid')))
    .map((e): KnownWorker => ({
      sid: str(e, 'worker_sid'),
      friendlyName: str(e, 'worker_name'),
      attributes: jsonField(e, 'worker_attributes') ?? {},
      activitySid: str(e, 'worker_activity_sid'),
      deleted: true,
    }));

  const complete = (l: RawEvent[]) => l.length < PAGE;
  const evidence: WorkerEvidence = {
    before:
      complete(activityBefore) && complete(editsBefore) ? activityBefore.concat(editsBefore) : [],
    after: activityAfter.concat(editsAfter),
    activityComplete: complete(activityAfter),
    editsComplete: complete(editsAfter),
  };
  const past = await mapLimit(living.concat(gone), concurrency, async (w): Promise<PastWorker> => {
    const offered = story.offered.find((o) => o.sid === w.sid);
    if (offered) return finish({ ...w, ...offered }, 'recorded', 'recorded');
    let state = workerAt(w, evidence, at);
    if (
      (state.activityEvidence === 'guess' || state.attributesEvidence === 'guess') &&
      Date.now() - started < LOOKUP_BUDGET_MS
    ) {
      const own = (await ws.events.list({
        workerSid: w.sid,
        startDate: oldest,
        endDate: to,
        pageSize: PAGE,
        limit: PAGE,
      })) as RawEvent[];
      if (complete(own)) state = workerAt(w, { ...evidence, before: own }, at);
    }
    return finish(state, state.activityEvidence, state.attributesEvidence);
  });
  // An offered worker whose deletion is missing from the events still belongs in the list.
  for (const o of story.offered) {
    if (!past.some((w) => w.sid === o.sid))
      past.push(finish({ ...o, deleted: true }, 'recorded', 'recorded'));
  }
  return buildHistory(story, past, now);

  function finish(w: KnownWorker, activityEvidence: Evidence, attributesEvidence: Evidence) {
    const activity = activities.find((a) => a.sid === w.activitySid);
    return {
      ...w,
      activityName: activity?.friendlyName ?? 'an activity that no longer exists',
      available: activity?.available ?? false,
      activityEvidence,
      attributesEvidence,
    };
  }
}

const FINISHED = 50;
/** Events come oldest first, so look at the last hour, then further back until there are enough. */
const WINDOWS_HOURS = [1, 24, 7 * 24, 29 * 24];
const KINDS: [string, FinishedOutcome][] = [
  // First wins if a task has several: a completed task can be deleted afterwards.
  ['task.completed', 'completed'],
  ['task.canceled', 'canceled'],
  ['task.deleted', 'deleted'],
];

export async function fetchFinished(
  client: Twilio,
  workspaceSid: string,
  now: Date,
): Promise<FinishedTasksResponse> {
  const ws = client.taskrouter.v1.workspaces(workspaceSid);
  let tasks: FinishedTask[] = [];
  for (const hours of WINDOWS_HOURS) {
    const startDate = new Date(now.getTime() - hours * 3_600_000);
    const lists = await Promise.all(
      KINDS.map(([eventType]) =>
        ws.events.list({ eventType, startDate, pageSize: PAGE, limit: PAGE }),
      ),
    );
    const found = new Map<string, FinishedTask>();
    lists.forEach((list, i) => {
      for (const e of list as RawEvent[]) {
        const sid = str(e, 'task_sid');
        if (!sid || found.has(sid)) continue;
        found.set(sid, {
          sid,
          endedAt: new Date(msOf(e)).toISOString(),
          outcome: (KINDS[i] as [string, FinishedOutcome])[1],
          reason: str(e, 'task_canceled_reason') || str(e, 'task_completed_reason') || null,
          channel: str(e, 'task_channel_unique_name'),
          queueName: str(e, 'task_queue_name') || null,
          workflowName: str(e, 'workflow_name') || null,
        });
      }
    });
    tasks = [...found.values()].sort((a, b) => b.endedAt.localeCompare(a.endedAt));
    if (tasks.length >= FINISHED) break;
  }
  return { generatedAt: now.toISOString(), tasks: tasks.slice(0, FINISHED) };
}
