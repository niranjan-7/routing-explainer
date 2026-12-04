import '@twilio-labs/serverless-runtime-types';
import type {
  Context,
  ServerlessCallback,
  ServerlessFunctionSignature,
} from '@twilio-labs/serverless-runtime-types/types';
import type { Twilio as TwilioClient } from 'twilio';
import { validator } from 'twilio-flex-token-validator';
import { handleRoutingReport, type TokenResult } from '../src/handler';

type Env = {
  ACCOUNT_SID: string;
  AUTH_TOKEN: string;
  /** The TaskRouter (Flex) workspace to explain. During development: the SEEDED demo workspace. */
  TWILIO_WORKSPACE_SID: string;
};

type Event = {
  Token?: string;
  taskSid?: string;
  request: { cookies: Record<string, string>; headers: Record<string, string>; method?: string };
};

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export const handler: ServerlessFunctionSignature<Env, Event> = async (
  context: Context<Env>,
  event: Event,
  callback: ServerlessCallback,
) => {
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

  const result = await handleRoutingReport(event, {
    validateToken: (token) =>
      validator(token, context.ACCOUNT_SID, context.AUTH_TOKEN) as Promise<TokenResult>,
    // The runtime bundles its own twilio version; the API surface used here is identical.
    client: context.getTwilioClient() as unknown as TwilioClient,
    workspaceSid: context.TWILIO_WORKSPACE_SID,
  });
  response.setStatusCode(result.status);
  response.setBody(result.body);
  return callback(null, response);
};
