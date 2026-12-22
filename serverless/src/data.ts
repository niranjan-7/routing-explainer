import type { JsonValue } from './types';

/** The parts of a workspace that don't depend on a task. */
export type Workspace = Pick<RoutingData, 'queues' | 'activities' | 'workers'>;

/** Everything the workflow linter needs, already fetched. */
export interface LintData extends Workspace {
  /** `configuration` is the raw JSON text: broken JSON is something to report, not to throw on. */
  workflows: { sid: string; friendlyName: string; configuration: string }[];
  /** Attributes of a sample of current tasks. */
  taskAttributes: Record<string, JsonValue>[];
  /** Set to true if the list was not available, so that nothing is reported as missing from it. */
  unknown?: { queues?: boolean; activities?: boolean };
}

type Channel = { assigned: number; configured: number; available: boolean };

/** Everything the stuck-task overview needs, already fetched. */
export interface OverviewData extends Workspace {
  /** By SID. `configuration` is the raw JSON text. */
  workflows: Record<string, { friendlyName: string; configuration: string }>;
  /** Waiting tasks, oldest first. */
  tasks: (RoutingData['task'] & { workflowSid: string })[];
  hasMore: boolean;
  /** By worker SID, then channel. A missing worker was not looked up. */
  channels: Record<string, Record<string, Channel>>;
}

/** Everything the report builder needs, already fetched. Pure data: no Twilio types. */
export interface RoutingData {
  task: {
    sid: string;
    attributes: Record<string, JsonValue>;
    assignmentStatus: string;
    channel: string;
    ageSeconds: number;
    priority: number;
    dateCreated: string;
    /** The queue TaskRouter says the task is in now (null once assigned/canceled). */
    queueSid: string | null;
    queueName: string | null;
  };
  workflow: { sid: string; friendlyName: string; configuration: unknown };
  queues: {
    sid: string;
    friendlyName: string;
    targetWorkers: string;
    maxReservedWorkers: number;
    taskOrder: 'FIFO' | 'LIFO';
  }[];
  activities: { sid: string; friendlyName: string; available: boolean }[];
  workers: {
    sid: string;
    friendlyName: string;
    activitySid: string;
    activityName: string;
    attributes: Record<string, JsonValue>;
  }[];
  /**
   * The worker's channel record for THE TASK'S CHANNEL, only for workers whose expressions and
   * activity already pass (see `selectChannelCandidates`). `null` means the worker has no such
   * channel record; a missing key means it was not looked up.
   */
  workerChannels: Record<
    string,
    { assigned: number; configured: number; available: boolean } | null
  >;
  /** Pending tasks in the task's current queue (excluding the task itself is not required). */
  pendingTasks: { sid: string; priority: number; dateCreated: string }[];
}
