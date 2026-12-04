import '@twilio-labs/serverless-runtime-types';
import type {
  Context,
  ServerlessCallback,
  ServerlessFunctionSignature,
} from '@twilio-labs/serverless-runtime-types/types';
import type { Twilio as TwilioClient } from 'twilio';
import { validator } from 'twilio-flex-token-validator';
import type { Event as CoreEvent, HandlerDeps, HandlerResponse, TokenResult } from './handler';

type Env = {
  ACCOUNT_SID: string;
  AUTH_TOKEN: string;
  /** The TaskRouter (Flex) workspace to explain. During development: the SEEDED demo workspace. */
  TWILIO_WORKSPACE_SID: string;
};

type Event = CoreEvent & {
  request: { cookies: Record<string, string>; headers: Record<string, string>; method?: string };
};

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

/** Wraps a pure handler as a Twilio Function: CORS, preflight, token validator, JSON body. */
export function createFunction(
  run: (event: CoreEvent, deps: HandlerDeps) => Promise<HandlerResponse<unknown>>,
): ServerlessFunctionSignature<Env, Event> {
  return async (context: Context<Env>, event: Event, callback: ServerlessCallback) => {
    const response = new Twilio.Response();
    for (const [k, v] of Object.entries(CORS)) response.appendHeader(k, v);
    response.appendHeader('Content-Type', 'application/json');

    if (event.request?.method === 'OPTIONS') {
      response.setStatusCode(204);
      return callback(null, response);
    }
    if (!context.TWILIO_WORKSPACE_SID) {
      response.setStatusCode(500);
      response.setBody({
        error: {
          code: 'not_configured',
          message: 'TWILIO_WORKSPACE_SID is not set for this Function.',
        },
      });
      return callback(null, response);
    }

    const result = await run(event, {
      validateToken: (token) =>
        validator(token, context.ACCOUNT_SID, context.AUTH_TOKEN) as Promise<TokenResult>,
      // The runtime bundles its own twilio version; the API surface used here is identical.
      client: context.getTwilioClient() as unknown as TwilioClient,
      workspaceSid: context.TWILIO_WORKSPACE_SID,
    });
    response.setStatusCode(result.status);
    response.setBody(result.body as object);
    return callback(null, response);
  };
}
