import type { Twilio } from 'twilio';
import { fetchRoutingData } from './fetch';
import { buildReport, ReportError } from './report';
import type { ErrorBody, RoutingReport } from './types';

export interface TokenResult {
  valid?: boolean;
  roles?: string[];
}

export interface HandlerDeps {
  /** Validates a Flex JWE token (twilio-flex-token-validator). Rejects if invalid. */
  validateToken(token: string): Promise<TokenResult>;
  client: Twilio;
  workspaceSid: string;
  now?: () => Date;
}

export interface HandlerResponse<T> {
  status: number;
  body: T | ErrorBody;
}

const TASK_SID = /^WT[0-9a-fA-F]{32}$/;
const ALLOWED_ROLES = ['supervisor', 'admin'];

const fail = (status: number, code: string, message: string): HandlerResponse<never> => ({
  status,
  body: { error: { code, message } },
});

/**
 * Authenticates the Flex token, requires the supervisor or admin role (SPEC 5.2), then builds
 * the report. Error messages are written for supervisors, not developers.
 */
export async function handleRoutingReport(
  event: { Token?: string; taskSid?: string },
  deps: HandlerDeps,
): Promise<HandlerResponse<RoutingReport>> {
  if (!event.Token)
    return fail(401, 'missing_token', 'Sign-in token missing. Reload Flex and try again.');

  let result: TokenResult;
  try {
    result = await deps.validateToken(event.Token);
  } catch {
    return fail(
      403,
      'invalid_token',
      'Your Flex session is not valid or has expired. Reload Flex and try again.',
    );
  }
  if (!result.valid) {
    return fail(
      403,
      'invalid_token',
      'Your Flex session is not valid or has expired. Reload Flex and try again.',
    );
  }
  if (!(result.roles ?? []).some((r) => ALLOWED_ROLES.includes(r))) {
    return fail(403, 'forbidden', 'Only supervisors and admins can use the Routing Explainer.');
  }

  if (!event.taskSid || !TASK_SID.test(event.taskSid)) {
    return fail(
      400,
      'bad_task_sid',
      'Enter a task SID: it starts with WT and is 34 characters long.',
    );
  }

  try {
    const data = await fetchRoutingData(deps.client, deps.workspaceSid, event.taskSid);
    return { status: 200, body: buildReport(data, deps.now?.()) };
  } catch (e) {
    if (e instanceof ReportError) return fail(422, 'cannot_explain', e.message);
    const status = (e as { status?: number }).status;
    if (status === 429)
      return fail(
        503,
        'rate_limited',
        'Twilio is rate limiting requests. Wait a few seconds and try again.',
      );
    console.error('routing-report failed', (e as Error).message);
    return fail(
      500,
      'internal',
      'Something went wrong while reading TaskRouter. Try again; if it keeps happening, check the Function logs.',
    );
  }
}
