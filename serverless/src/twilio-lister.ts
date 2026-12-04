import type { Twilio } from 'twilio';
import { ExpressionRejected, type WorkerLister } from './verify';

/**
 * TaskRouter's own evaluation, via the Workers list filters (READ-ONLY).
 * https://www.twilio.com/docs/taskrouter/api/worker#read-multiple-worker-resources
 * A 400 means TaskRouter refused the expression itself; anything else is a real failure.
 */
export function twilioWorkerLister(client: Twilio, workspaceSid: string): WorkerLister {
  return {
    async list(filter) {
      try {
        const workers = await client.taskrouter.v1
          .workspaces(workspaceSid)
          .workers.list({ ...filter, pageSize: 100 });
        return workers.map((w) => w.sid);
      } catch (e) {
        if ((e as { status?: number }).status === 400) {
          throw new ExpressionRejected((e as Error).message);
        }
        throw e;
      }
    },
  };
}
