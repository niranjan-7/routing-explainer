/** The narrow slice of the TaskRouter REST API the seed script needs. */
export interface Ref {
  sid: string;
  friendlyName: string;
}

export type ChildKind = 'tasks' | 'workflows' | 'taskQueues' | 'workers';

export interface TaskRouterApi {
  createWorkspace(p: { friendlyName: string; multiTaskEnabled: boolean }): Promise<Ref>;
  /** Returns null when the workspace does not exist. */
  fetchWorkspace(workspaceSid: string): Promise<Ref | null>;
  deleteWorkspace(workspaceSid: string): Promise<void>;

  listActivities(ws: string): Promise<(Ref & { available: boolean })[]>;
  listTaskChannels(ws: string): Promise<{ sid: string; uniqueName: string }[]>;
  createTaskChannel(ws: string, p: { friendlyName: string; uniqueName: string }): Promise<void>;

  createTaskQueue(ws: string, p: { friendlyName: string; targetWorkers: string }): Promise<Ref>;
  createWorkflow(
    ws: string,
    p: { friendlyName: string; configuration: string; taskReservationTimeout?: number },
  ): Promise<Ref>;
  createWorker(
    ws: string,
    p: { friendlyName: string; attributes: string; activitySid: string },
  ): Promise<Ref>;
  setWorkerChannel(
    ws: string,
    workerSid: string,
    channel: string,
    p: { capacity: number; available: boolean },
  ): Promise<void>;

  createTask(
    ws: string,
    p: { workflowSid: string; attributes: string; taskChannel: string },
  ): Promise<{ sid: string }>;
  listPendingReservations(ws: string, taskSid: string): Promise<{ sid: string }[]>;
  acceptReservation(ws: string, taskSid: string, reservationSid: string): Promise<void>;

  /** Friendly name (for a task, its `demo_seed` attribute), or null if it no longer exists. */
  childName(ws: string, kind: ChildKind, sid: string): Promise<string | null>;
  listChildren(ws: string, kind: ChildKind): Promise<{ sid: string }[]>;
  deleteChild(ws: string, kind: ChildKind, sid: string): Promise<void>;
}
