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
  WhatIfChanges,
  WhatIfResponse,
  WorkflowMapResponse,
  WorkflowsResponse,
} from './types';

/** An error with a message already written for a supervisor. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface Api {
  report(taskSid: string): Promise<RoutingReport>;
  verify(taskSid: string, probes: boolean): Promise<VerifyReport>;
  pendingTasks(): Promise<PendingTasksResponse>;
  timeline(taskSid: string): Promise<TimelineResponse>;
  lint(): Promise<LintReport>;
  overview(): Promise<OverviewResponse>;
  finished(): Promise<FinishedTasksResponse>;
  history(taskSid: string): Promise<HistoryResponse>;
  suggest(taskSid: string): Promise<SuggestResponse>;
  whatIf(taskSid: string, changes: WhatIfChanges): Promise<WhatIfResponse>;
  workflows(): Promise<WorkflowsResponse>;
  tryWorkflow(workflowSid: string, configuration: string): Promise<TryWorkflowResponse>;
  tryPast(workflowSid: string, configuration: string, days: number): Promise<TryPastResponse>;
  gaps(days: number): Promise<GapsResponse>;
  map(workflowSid: string): Promise<WorkflowMapResponse>;
}

export interface ApiOptions {
  baseUrl: string;
  /** Called per request so a refreshed Flex token is always used. */
  getToken: () => string;
  fetchImpl?: typeof fetch;
}

const FALLBACK: Record<number, string> = {
  401: 'Your Flex session has expired. Reload Flex and try again.',
  403: 'You do not have access to the Routing Explainer.',
  404: 'The Routing Explainer service was not found. Check the Functions URL in the plugin settings.',
  429: 'Too many requests. Wait a few seconds and try again.',
};

export function createApi(opts: ApiOptions): Api {
  const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const base = opts.baseUrl.replace(/\/+$/, '');

  async function post<T>(path: string, params: Record<string, string>): Promise<T> {
    let res: Response;
    try {
      // application/x-www-form-urlencoded is a "simple" request: no CORS preflight needed.
      res = await doFetch(`${base}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ Token: opts.getToken(), ...params }).toString(),
      });
    } catch {
      throw new ApiError(
        'Could not reach the Routing Explainer service. Check your connection and that the Functions are deployed.',
        'network',
        0,
      );
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const err = (body as ErrorBody | null)?.error;
      throw new ApiError(
        err?.message ??
          FALLBACK[res.status] ??
          `The service returned an unexpected error (${res.status}).`,
        err?.code ?? 'http_' + res.status,
        res.status,
      );
    }
    if (body === null || typeof body !== 'object') {
      throw new ApiError(
        'The service returned an unreadable response.',
        'bad_response',
        res.status,
      );
    }
    return body as T;
  }

  return {
    report: (taskSid) => post<RoutingReport>('routing-report', { taskSid }),
    verify: (taskSid, probes) =>
      post<VerifyReport>('routing-verify', { taskSid, ...(probes ? { probes: 'true' } : {}) }),
    pendingTasks: () => post<PendingTasksResponse>('routing-tasks', {}),
    timeline: (taskSid) => post<TimelineResponse>('routing-timeline', { taskSid }),
    lint: () => post<LintReport>('routing-lint', {}),
    finished: () => post<FinishedTasksResponse>('routing-finished', {}),
    history: (taskSid) => post<HistoryResponse>('routing-history', { taskSid }),
    overview: () => post<OverviewResponse>('routing-overview', {}),
    suggest: (taskSid) => post<SuggestResponse>('routing-suggest', { taskSid }),
    whatIf: (taskSid, changes) =>
      post<WhatIfResponse>('routing-whatif', { taskSid, changes: JSON.stringify(changes) }),
    workflows: () => post<WorkflowsResponse>('routing-workflows', {}),
    tryWorkflow: (workflowSid, configuration) =>
      post<TryWorkflowResponse>('routing-tryworkflow', { workflowSid, configuration }),
    tryPast: (workflowSid, configuration, days) =>
      post<TryPastResponse>('routing-trypast', { workflowSid, configuration, days: String(days) }),
    gaps: (days) => post<GapsResponse>('routing-gaps', { days: String(days) }),
    map: (workflowSid) => post<WorkflowMapResponse>('routing-map', { workflowSid }),
  };
}
