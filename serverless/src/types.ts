/**
 * Types shared by the Functions and the Flex plugin (SPEC 5.2). Type-only: no runtime imports,
 * so the plugin can import this file without pulling in server code.
 */

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type Reason =
  /** The queue's target_workers (scope 'queue') or the target expression (scope 'target') is false. */
  | { code: 'expression_failed'; scope: 'queue' | 'target'; clauses: string[] }
  | { code: 'activity_unavailable'; activityName: string }
  | { code: 'no_capacity'; channel: string; assigned: number; configured: number }
  | { code: 'channel_unavailable'; channel: string };

export interface WorkerCell {
  eligible: boolean;
  reasons: Reason[];
}

export interface WorkerRow {
  sid: string;
  friendlyName: string;
  activityName: string;
  /** ONLY the attributes referenced by the expressions (privacy, SPEC 5.2). */
  attributes: Record<string, JsonValue>;
  /** One cell per entry in `targetTrace`, same order. */
  cells: WorkerCell[];
}

export interface FilterTraceEntry {
  kind: 'filter' | 'default';
  /** Index in the workflow's filters; null for the default filter. */
  index: number | null;
  friendlyName: string | null;
  expression: string | null;
  /** The expression is true for this task (a later filter can match too but never wins). */
  matched: boolean;
  /** This is the filter TaskRouter uses: the first match, or the default filter. */
  winner: boolean;
  /** Matches too, and is used if the last step of the filter before it is skipped. */
  fallback: boolean;
  /** Smallest failing clauses, with actual values, when `matched` is false. */
  failingClauses: string[];
  parseError: string | null;
}

export type TargetStatus = 'current' | 'passed' | 'skipped' | 'upcoming';

export interface TargetTraceEntry {
  index: number;
  /** The filter this step belongs to; null for the default filter. */
  filterIndex: number | null;
  filterName: string | null;
  /** A timeout here cancels the task: only skip_if leads to another filter. */
  lastOfFilter: boolean;
  queueSid: string;
  queueName: string;
  queueTargetWorkers: string;
  targetExpression: string | null;
  /** `(<target_workers>) AND (<target expression>)` */
  combinedExpression: string;
  skipIf: string | null;
  /** Result of skip_if for this task; null when there is no skip_if. */
  skipIfResult: boolean | null;
  timeoutSeconds: number | null;
  /** Cumulative offsets (seconds since the task was created) at which this step is active. */
  startsAtSeconds: number;
  endsAtSeconds: number | null;
  status: TargetStatus;
}

export interface QueueFinding {
  queueSid: string;
  name: string;
  maxReservedWorkers: number;
  /** Workers whose attributes satisfy the queue's target_workers. */
  matchingWorkers: number;
  /** ...of which are in an available activity. */
  availableMatchingWorkers: number;
  /** 1-based position of this task among pending tasks in the queue; null if not in this queue. */
  position: number | null;
  tasksAhead: number | null;
  problems: string[];
}

export interface Verdict {
  /** Index into targetTrace the verdict is about; null if the task is past every step. */
  targetIndex: number | null;
  eligibleWorkers: number;
  summary: string;
}

export interface RoutingReport {
  generatedAt: string;
  task: {
    sid: string;
    assignmentStatus: string;
    channel: string;
    ageSeconds: number;
    priority: number;
    queueSid: string | null;
    queueName: string | null;
    /** ONLY the task attributes referenced by the workflow and queue expressions. */
    attributes: Record<string, JsonValue>;
  };
  workflow: { sid: string; friendlyName: string };
  filterTrace: FilterTraceEntry[];
  targetTrace: TargetTraceEntry[];
  currentTargetIndex: number | null;
  workers: WorkerRow[];
  /** For the "what if" panel: what can be changed. */
  activities: { sid: string; friendlyName: string; available: boolean }[];
  attributeNames: { worker: string[]; task: string[] };
  queues: QueueFinding[];
  verdict: Verdict;
  warnings: string[];
}

export interface RoutingReportRequest {
  Token: string;
  taskSid: string;
}

export interface ErrorBody {
  error: { code: string; message: string };
}

// ---------------------------------------------------------------------------------------------
// /routing-verify (SPEC 5.3)

export type VerifyKind =
  'queue_target_workers' | 'queue_membership' | 'target_expression' | 'availability' | 'probe';

export type VerifyOutcome =
  | 'agree'
  | 'disagree'
  /** We could not build a question TaskRouter can answer (e.g. a task value is missing). */
  | 'not_verifiable'
  /** We parsed it but TaskRouter refused the expression. */
  | 'twilio_rejected'
  /** TaskRouter accepted it but our parser refuses it (probes only). */
  | 'we_reject';

export interface WorkerRef {
  sid: string;
  friendlyName: string;
}

export interface VerifyCheck {
  kind: VerifyKind;
  label: string;
  /** Index into the report's targetTrace; null for checks that aren't about one step. */
  targetIndex: number | null;
  /** The expression sent to TaskRouter (task values inlined); null if none was sent. */
  expression: string | null;
  outcome: VerifyOutcome;
  /** Why it could not be verified or was rejected. */
  detail: string | null;
  /** Workers only our evaluator selected / only TaskRouter selected. */
  onlyOurs: WorkerRef[];
  onlyTwilio: WorkerRef[];
}

export interface VerifyReport {
  generatedAt: string;
  taskSid: string;
  workerCount: number;
  /** No check disagreed or was rejected (ignores probes). */
  agrees: boolean;
  summary: string;
  checks: VerifyCheck[];
  /** Present only when probes were requested: tests of behaviours the docs leave open. */
  probes: VerifyCheck[] | null;
}

export interface RoutingVerifyRequest extends RoutingReportRequest {
  probes?: string;
}

// ---------------------------------------------------------------------------------------------
// /routing-tasks: the pending-task picker in the plugin (SPEC 5.4; not in SPEC section 3)

export interface PendingTask {
  sid: string;
  status: string;
  channel: string;
  ageSeconds: number;
  priority: number;
  queueName: string | null;
}

export interface PendingTasksResponse {
  generatedAt: string;
  tasks: PendingTask[];
  /** More pending tasks exist than were returned. */
  hasMore: boolean;
}

/** One TaskRouter event for the task, worded for supervisors (M6). */
export interface TimelineEvent {
  at: string;
  eventType: string;
  /** Plain-English line, e.g. "Entered queue General". */
  label: string;
  tone: 'info' | 'good' | 'bad';
  /** Resolved names only (queue, worker); never task or worker attributes. */
  queueName?: string;
  workerName?: string;
}

export interface TimelineResponse {
  generatedAt: string;
  events: TimelineEvent[];
  /** Events older than TaskRouter's 30 day retention, or past our cap, are not shown. */
  note: string | null;
}

// ---------------------------------------------------------------------------------------------
// /routing-lint: problems in the workflows and queues themselves, without looking at one task

export type LintRule =
  | 'invalid_config'
  | 'broken_expression'
  | 'unknown_queue'
  | 'unknown_activity'
  | 'unknown_skip_variable'
  | 'filter_never_matches'
  | 'filter_never_reached'
  | 'filter_without_steps'
  | 'step_never_reached'
  | 'step_never_matches'
  | 'step_no_workers'
  | 'queue_no_workers'
  | 'missing_default_filter'
  | 'unprefixed_attribute'
  | 'unknown_worker_attribute'
  | 'unknown_worker_value'
  | 'unknown_task_attribute';

export interface LintFinding {
  rule: LintRule;
  severity: 'error' | 'warning' | 'info';
  /** 'possible' findings are educated guesses, e.g. a likely misspelling. */
  certainty: 'certain' | 'possible';
  /** Null for a queue that is checked on its own. */
  workflow: { sid: string; friendlyName: string } | null;
  /** Where in the workflow or queue, e.g. `Filter "Billing", step 2`. */
  location: string;
  message: string;
  /** What to look at or change. */
  hint: string | null;
  expression: string | null;
}

export interface LintReport {
  generatedAt: string;
  workflowCount: number;
  queueCount: number;
  workerCount: number;
  /** Current tasks whose attribute names were compared with the filters. */
  taskSampleCount: number;
  /** Most serious first. */
  findings: LintFinding[];
}

// ---------------------------------------------------------------------------------------------
// /routing-whatif: the same report with pretend changes. Nothing is ever written to TaskRouter.

export interface WorkerChange {
  /** By attribute name (`skills`, `contact.region`); null removes the attribute. */
  attributes?: Record<string, JsonValue>;
  activitySid?: string;
  /** Capacity on the task's channel. */
  capacity?: number;
  /** Whether the worker accepts the task's channel at all. */
  channelAvailable?: boolean;
}

export interface WhatIfChanges {
  workers?: Record<string, WorkerChange>;
  task?: { attributes: Record<string, JsonValue> };
}

export interface WhatIfRequest extends RoutingReportRequest {
  /** WhatIfChanges as JSON text. */
  changes: string;
}

export interface WhatIfResponse {
  /** Both reports come from the same reading of TaskRouter, so every difference is the change. */
  before: RoutingReport;
  after: RoutingReport;
  notes: string[];
}

// ---------------------------------------------------------------------------------------------
// /routing-overview: why every waiting task is waiting

export type StuckCause =
  /** No worker matches the step's expressions. */
  | 'no_match'
  /** Workers match, but all are in an unavailable activity. */
  | 'nobody_available'
  /** Workers match and are available, but have no room on the task's channel. */
  | 'at_capacity'
  /** Workers match and are available, but do not accept the task's channel. */
  | 'channel_off'
  /** A worker can take it, so it should be offered soon or is behind older tasks. */
  | 'can_route'
  /** It is being offered to a worker right now. */
  | 'being_offered'
  /** It is past every step, or its workflow can't be read. */
  | 'no_step'
  /** Too many workers to look up everyone's capacity. */
  | 'not_checked';

export interface OverviewTask extends PendingTask {
  workflowName: string;
  /** 1-based step the task is on; null for `no_step`. */
  step: number | null;
  cause: StuckCause;
  /** The report's verdict for this task. */
  summary: string;
}

export interface OverviewResponse {
  generatedAt: string;
  tasks: OverviewTask[];
  /** More tasks are waiting than were checked. */
  hasMore: boolean;
}

// ---------------------------------------------------------------------------------------------
// /routing-suggest: small changes that would get the task moving, each one checked with "what if"

export interface SuggestedFix {
  workerSid: string;
  workerName: string;
  /** Can be sent to /routing-whatif as it is. Attributes hold the complete new value. */
  change: WorkerChange;
}

export interface SuggestResponse {
  generatedAt: string;
  /** Easiest first. */
  fixes: SuggestedFix[];
  /** Why there are none. */
  note: string | null;
}
