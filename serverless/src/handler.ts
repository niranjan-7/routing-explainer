import type { Twilio } from 'twilio';
import { fetchRoutingData } from './fetch';
import { buildReport, ReportError } from './report';
import { twilioWorkerLister } from './twilio-lister';
import type { ErrorBody, PendingTasksResponse, RoutingReport, VerifyReport } from './types';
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
  if (e instanceof ReportError) return fail(422, 'cannot_explain', e.message);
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
