import type { Twilio } from 'twilio';
import { fetchLintData, fetchOverviewData, fetchRoutingData } from './fetch';
import { fetchGaps, gaps } from './gaps';
import { fetchFinished, fetchHistory } from './history-fetch';
import { lint } from './lint';
import { overview } from './overview';
import { workflowMap } from './map';
import { buildReport, ReportError } from './report';
import { BadChanges, parseChanges, whatIf, whatIfCandidates } from './whatif';
import { suggest, suggestCandidates } from './suggest';
import { fetchPast, parseDays, tryPast } from './trypast';
import { parseTrial, parseWorkflowSid, tryCandidates, tryWorkflow } from './tryworkflow';
import { twilioWorkerLister } from './twilio-lister';
import { buildTimeline, type RawEvent } from './timeline';
import type {
  ErrorBody,
  FinishedTasksResponse,
  GapsResponse,
  HistoryResponse,
  LintReport,
  OverviewResponse,
  PendingTasksResponse,
  RoutingReport,
  SuggestResponse,
  TimelineResponse,
  TryPastResponse,
  TryWorkflowResponse,
  VerifyReport,
  WhatIfResponse,
  WorkflowMapResponse,
  WorkflowsResponse,
} from './types';
import { verifyTask, type WorkerLister } from './verify';

export interface TokenResult {
  valid?: boolean;
  roles?: string[];
}

export interface HandlerDeps {
  /** Validates a Flex JWE token (twilio-flex-token-validator). Rejects if invalid. */
  validateToken(token: string): Promise<TokenResult>;
  client: Twilio;
  workspaceSid: string;
  /** Overrides TaskRouter's Workers filter (tests). */
  lister?: WorkerLister;
  now?: () => Date;
}

export interface HandlerResponse<T> {
  status: number;
  body: T | ErrorBody;
}

export interface Event {
  Token?: string;
  taskSid?: string;
  probes?: string;
  changes?: string;
  workflowSid?: string;
  configuration?: string;
  days?: string;
}

const TASK_SID = /^WT[0-9a-fA-F]{32}$/;
const ALLOWED_ROLES = ['supervisor', 'admin'];

const fail = (status: number, code: string, message: string): HandlerResponse<never> => ({
  status,
  body: { error: { code, message } },
});

/** Token, role and SID checks shared by every Function. Returns an error response, or null. */
async function authorize(
  event: Event,
  deps: HandlerDeps,
  needTask = true,
): Promise<HandlerResponse<never> | null> {
  if (!event.Token)
    return fail(401, 'missing_token', 'Sign-in token missing. Reload Flex and try again.');

  const invalid = () =>
    fail(
      403,
      'invalid_token',
      'Your Flex session is not valid or has expired. Reload Flex and try again.',
    );
  let result: TokenResult;
  try {
    result = await deps.validateToken(event.Token);
  } catch {
    return invalid();
  }
  if (!result.valid) return invalid();
  if (!(result.roles ?? []).some((r) => ALLOWED_ROLES.includes(r))) {
    return fail(403, 'forbidden', 'Only supervisors and admins can use the Routing Explainer.');
  }
  if (needTask && (!event.taskSid || !TASK_SID.test(event.taskSid))) {
    return fail(
      400,
      'bad_task_sid',
      'Enter a task SID: it starts with WT and is 34 characters long.',
    );
  }
  return null;
}

function mapError(e: unknown, fn: string): HandlerResponse<never> {
  if (e instanceof BadChanges) return fail(400, 'bad_changes', e.message);
  if (e instanceof ReportError) return fail(422, e.code, e.message);
  if ((e as { status?: number }).status === 429) {
    return fail(
      503,
      'rate_limited',
      'Twilio is rate limiting requests. Wait a few seconds and try again.',
    );
  }
  console.error(`${fn} failed`, (e as Error).message);
  return fail(
    500,
    'internal',
    'Something went wrong while reading TaskRouter. Try again; if it keeps happening, check the Function logs.',
  );
}

/**
 * Authenticates the Flex token, requires the supervisor or admin role (SPEC 5.2), then builds
 * the report. Error messages are written for supervisors, not developers.
 */
export async function handleRoutingReport(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<RoutingReport>> {
  const denied = await authorize(event, deps);
  if (denied) return denied;
  try {
    const data = await fetchRoutingData(deps.client, deps.workspaceSid, event.taskSid as string);
    return { status: 200, body: buildReport(data, deps.now?.()) };
  } catch (e) {
    return mapError(e, 'routing-report');
  }
}

/** The report with pretend changes, next to the real one. Read-only: nothing is saved. */
export async function handleRoutingWhatIf(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<WhatIfResponse>> {
  const denied = await authorize(event, deps);
  if (denied) return denied;
  try {
    const changes = parseChanges(event.changes);
    const data = await fetchRoutingData(
      deps.client,
      deps.workspaceSid,
      event.taskSid as string,
      10,
      { candidates: (d) => whatIfCandidates(d, changes) },
    );
    return { status: 200, body: whatIf(data, changes, deps.now?.()) };
  } catch (e) {
    return mapError(e, 'routing-whatif');
  }
}

/** Small changes that would let a worker take the task. Suggests only: nothing is saved. */
export async function handleRoutingSuggest(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<SuggestResponse>> {
  const denied = await authorize(event, deps);
  if (denied) return denied;
  try {
    const data = await fetchRoutingData(
      deps.client,
      deps.workspaceSid,
      event.taskSid as string,
      10,
      { candidates: suggestCandidates },
    );
    return { status: 200, body: suggest(data, deps.now?.()) };
  } catch (e) {
    return mapError(e, 'routing-suggest');
  }
}

/** SPEC 5.3: compares our evaluator with TaskRouter's own. Same auth as the report. */
export async function handleRoutingVerify(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<VerifyReport>> {
  const denied = await authorize(event, deps);
  if (denied) return denied;
  try {
    const data = await fetchRoutingData(
      deps.client,
      deps.workspaceSid,
      event.taskSid as string,
      10,
      {
        includeChannels: false,
      },
    );
    const lister = deps.lister ?? twilioWorkerLister(deps.client, deps.workspaceSid);
    const body = await verifyTask(data, lister, {
      probes: event.probes === 'true',
      now: deps.now,
    });
    return { status: 200, body };
  } catch (e) {
    return mapError(e, 'routing-verify');
  }
}

/** Problems in the workspace's workflows and queues. Read-only, same auth as the report. */
export async function handleRoutingLint(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<LintReport>> {
  const denied = await authorize(event, deps, false);
  if (denied) return denied;
  try {
    const data = await fetchLintData(deps.client, deps.workspaceSid);
    return { status: 200, body: lint(data, deps.now?.()) };
  } catch (e) {
    return mapError(e, 'routing-lint');
  }
}

/** Why every waiting task is waiting. Read-only, same auth as the report. */
export async function handleRoutingOverview(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<OverviewResponse>> {
  const denied = await authorize(event, deps, false);
  if (denied) return denied;
  try {
    const data = await fetchOverviewData(deps.client, deps.workspaceSid);
    return { status: 200, body: overview(data, deps.now?.()) };
  } catch (e) {
    return mapError(e, 'routing-overview');
  }
}

/** The workflows as they are saved now, for the editor. Read-only, same auth as the report. */
export async function handleRoutingWorkflows(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<WorkflowsResponse>> {
  const denied = await authorize(event, deps, false);
  if (denied) return denied;
  try {
    const ws = deps.client.taskrouter.v1.workspaces(deps.workspaceSid);
    const [workflows, queues] = await Promise.all([ws.workflows.list(), ws.taskQueues.list()]);
    return {
      status: 200,
      body: {
        generatedAt: (deps.now?.() ?? new Date()).toISOString(),
        workflows: workflows.map((w) => ({
          sid: w.sid,
          friendlyName: w.friendlyName,
          configuration: w.configuration,
        })),
        queues: queues.map((q) => ({ sid: q.sid, friendlyName: q.friendlyName })),
      },
    };
  } catch (e) {
    return mapError(e, 'routing-workflows');
  }
}

/** Where the waiting tasks would go with an edited workflow. Read-only: nothing is saved. */
export async function handleRoutingTryWorkflow(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<TryWorkflowResponse>> {
  const denied = await authorize(event, deps, false);
  if (denied) return denied;
  try {
    const trial = parseTrial(event.workflowSid, event.configuration);
    const data = await fetchOverviewData(deps.client, deps.workspaceSid, 10, {
      workflowSid: trial.workflowSid,
      candidates: (d) => tryCandidates(d, trial),
    });
    return { status: 200, body: tryWorkflow(data, trial, deps.now?.()) };
  } catch (e) {
    return mapError(e, 'routing-tryworkflow');
  }
}

/** Where tasks of the last days would have gone with an edited workflow. Read-only. */
export async function handleRoutingTryPast(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<TryPastResponse>> {
  const denied = await authorize(event, deps, false);
  if (denied) return denied;
  try {
    const trial = parseTrial(event.workflowSid, event.configuration);
    const days = parseDays(event.days);
    const now = deps.now?.() ?? new Date();
    const data = await fetchPast(deps.client, deps.workspaceSid, trial.workflowSid, days, now);
    return { status: 200, body: tryPast(data, trial, days, now) };
  } catch (e) {
    return mapError(e, 'routing-trypast');
  }
}

/** What the tasks of the last days needed, against today's workers. Read-only. */
export async function handleRoutingGaps(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<GapsResponse>> {
  const denied = await authorize(event, deps, false);
  if (denied) return denied;
  try {
    const days = parseDays(event.days);
    const now = deps.now?.() ?? new Date();
    const data = await fetchGaps(deps.client, deps.workspaceSid, days, now);
    return { status: 200, body: gaps(data, days, now) };
  } catch (e) {
    return mapError(e, 'routing-gaps');
  }
}

/** One workflow with the tasks waiting at each step. Read-only, same auth as the report. */
export async function handleRoutingMap(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<WorkflowMapResponse>> {
  const denied = await authorize(event, deps, false);
  if (denied) return denied;
  try {
    const workflowSid = parseWorkflowSid(event.workflowSid);
    const data = await fetchOverviewData(deps.client, deps.workspaceSid, 10, { workflowSid });
    return { status: 200, body: workflowMap(data, workflowSid, deps.now?.()) };
  } catch (e) {
    return mapError(e, 'routing-map');
  }
}

/** Recently finished tasks. Read-only, same auth as the report. */
export async function handleRoutingFinished(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<FinishedTasksResponse>> {
  const denied = await authorize(event, deps, false);
  if (denied) return denied;
  try {
    const now = deps.now?.() ?? new Date();
    return { status: 200, body: await fetchFinished(deps.client, deps.workspaceSid, now) };
  } catch (e) {
    return mapError(e, 'routing-finished');
  }
}

/** What happened to a task that is no longer waiting. Read-only, same auth as the report. */
export async function handleRoutingHistory(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<HistoryResponse>> {
  const denied = await authorize(event, deps);
  if (denied) return denied;
  try {
    const now = deps.now?.() ?? new Date();
    const body = await fetchHistory(deps.client, deps.workspaceSid, event.taskSid as string, now);
    return { status: 200, body };
  } catch (e) {
    return mapError(e, 'routing-history');
  }
}

const PENDING_LIMIT = 50;

/** Lists tasks still waiting to be routed, oldest first, for the plugin's task picker. */
export async function handleRoutingTasks(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<PendingTasksResponse>> {
  const denied = await authorize(event, deps, false);
  if (denied) return denied;
  try {
    const tasks = await deps.client.taskrouter.v1.workspaces(deps.workspaceSid).tasks.list({
      assignmentStatus: ['pending', 'reserved'],
      ordering: 'DateCreated:asc',
      limit: PENDING_LIMIT + 1,
    });
    return {
      status: 200,
      body: {
        generatedAt: (deps.now?.() ?? new Date()).toISOString(),
        hasMore: tasks.length > PENDING_LIMIT,
        tasks: tasks.slice(0, PENDING_LIMIT).map((t) => ({
          sid: t.sid,
          status: t.assignmentStatus,
          channel: t.taskChannelUniqueName,
          ageSeconds: t.age,
          priority: t.priority,
          queueName: t.taskQueueFriendlyName ?? null,
        })),
      },
    };
  } catch (e) {
    return mapError(e, 'routing-tasks');
  }
}

const EVENT_CAP = 500;
/** TaskRouter keeps events 30 days and answers 400 for a StartDate older than that. */
const RETENTION_DAYS = 30; // https://www.twilio.com/docs/taskrouter/api/event

/** The task's TaskRouter events as a timeline (SPEC 2, stretch). Read-only. */
export async function handleRoutingTimeline(
  event: Event,
  deps: HandlerDeps,
): Promise<HandlerResponse<TimelineResponse>> {
  const denied = await authorize(event, deps);
  if (denied) return denied;
  try {
    const now = deps.now?.() ?? new Date();
    const ws = deps.client.taskrouter.v1.workspaces(deps.workspaceSid);
    const start = new Date(now.getTime() - (RETENTION_DAYS - 1) * 86_400_000);
    const events = await ws.events.list({
      taskSid: event.taskSid as string,
      startDate: start,
      pageSize: 100,
      limit: EVENT_CAP + 1,
    });
    const raw: RawEvent[] = events.slice(0, EVENT_CAP).map((e) => ({
      eventType: e.eventType,
      eventDate: e.eventDate,
      eventDateMs: e.eventDateMs,
      description: e.description,
      resourceSid: e.resourceSid,
      eventData: e.eventData,
    }));
    const note =
      events.length > EVENT_CAP
        ? `Showing the first ${EVENT_CAP} events.`
        : raw.length === 0
          ? `No events yet. TaskRouter can take a few seconds to record them, and keeps them for ${RETENTION_DAYS} days.`
          : null;
    return {
      status: 200,
      body: {
        generatedAt: now.toISOString(),
        events: buildTimeline(raw),
        note,
      },
    };
  } catch (e) {
    return mapError(e, 'routing-timeline');
  }
}
