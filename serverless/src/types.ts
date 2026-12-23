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

// ---------------------------------------------------------------------------------------------
// /routing-finished and /routing-history: tasks that are no longer waiting, from TaskRouter Events

export type FinishedOutcome = 'completed' | 'canceled' | 'deleted';

export interface FinishedTask {
  sid: string;
  endedAt: string;
  outcome: FinishedOutcome;
  reason: string | null;
  channel: string;
  queueName: string | null;
  workflowName: string | null;
}

export interface FinishedTasksResponse {
  generatedAt: string;
  /** Most recent first. */
  tasks: FinishedTask[];
}

/**
 * How we know a worker's state at a past moment:
 * - `recorded`  : an event says so;
 * - `unchanged` : the worker has not been changed since, so today's value was true then too;
 * - `guess`     : it changed since and no event shows the old value, so this is today's value.
 */
export type Evidence = 'recorded' | 'unchanged' | 'guess';

export interface HistoryStep {
  at: string;
  /** Null while the task is still there. */
  until: string | null;
  reachedBy: 'start' | 'timeout' | 'skipped' | 'other';
  /** Null for the default filter. */
  filterName: string | null;
  isDefault: boolean;
  filterExpression: string | null;
  queueName: string | null;
  queueExpression: string | null;
  targetExpression: string | null;
}

export type OfferResult =
  'accepted' | 'rejected' | 'timeout' | 'canceled' | 'rescinded' | 'failed' | 'open';

export interface HistoryOffer {
  at: string;
  answeredAt: string | null;
  workerSid: string;
  workerName: string;
  result: OfferResult;
  /** ONLY the attributes the step's expressions read, as they were at the time. */
  attributes: Record<string, JsonValue>;
}

export interface HistoryWorker {
  sid: string;
  friendlyName: string;
  /** No longer exists. */
  deleted: boolean;
  activityName: string;
  activityEvidence: Evidence;
  attributesEvidence: Evidence;
  /** `could`: matched and was available. Whether there was room for the task is not recorded. */
  verdict: 'offered' | 'could' | 'unavailable' | 'no_match';
  failingClauses: string[];
}

export interface HistoryResponse {
  generatedAt: string;
  task: {
    sid: string;
    channel: string;
    workflowName: string | null;
    createdAt: string;
    endedAt: string | null;
    outcome: FinishedOutcome | 'assigned' | 'waiting';
    reason: string | null;
    /** ONLY the attributes the recorded expressions read. */
    attributes: Record<string, JsonValue>;
  };
  summary: string;
  steps: HistoryStep[];
  offers: HistoryOffer[];
  /** The moment `workers` describes: the offer that was accepted, else the last offer or the end. */
  decidedAt: string;
  workers: HistoryWorker[];
  notes: string[];
}

// ---------------------------------------------------------------------------------------------
// /routing-workflows and /routing-tryworkflow: try an edited workflow on the waiting tasks.
// Nothing is ever written to TaskRouter.

export interface WorkflowsResponse {
  generatedAt: string;
  /** `configuration` is the saved JSON text. */
  workflows: { sid: string; friendlyName: string; configuration: string }[];
  queues: { sid: string; friendlyName: string }[];
}

/** Where a task would be if it entered the workflow now. */
export interface TriedRoute {
  /** The filter whose step the task is on; null for the default filter, or for no step at all. */
  filterName: string | null;
  isDefault: boolean;
  /** 1-based, within that filter; null if no step takes the task. */
  step: number | null;
  queueName: string | null;
  cause: StuckCause;
  /** Workers who match the step's rules, and those of them who could take the task right now. */
  matchingWorkers: number;
  eligibleWorkers: number;
  summary: string;
}

export interface TriedTask {
  sid: string;
  channel: string;
  ageSeconds: number;
  /** `now`: other queue or workers straight away. `later`: only what happens if it keeps waiting. */
  change: 'now' | 'later' | 'none';
  before: TriedRoute;
  after: TriedRoute;
}

export interface TryWorkflowResponse {
  generatedAt: string;
  workflowName: string;
  /** Tasks waiting in this workflow, oldest first. */
  tasks: TriedTask[];
  /** More tasks are waiting in it than were tried. */
  hasMore: boolean;
  /** Mistakes the edit adds, as "Workflow health" would report them. */
  newFindings: LintFinding[];
}

// ---------------------------------------------------------------------------------------------
// /routing-trypast: the same edit, tried on tasks that entered the workflow in the last days

export interface PastRoute {
  /** The filter that takes the task; null for the default filter, or for none at all. */
  filterName: string | null;
  isDefault: boolean;
  /** Every step the task could go through, in order. Empty if nothing takes it. */
  steps: {
    queueName: string;
    /** The step's own rule for workers. */
    rule: string | null;
    skipIf: string | null;
    timeoutSeconds: number | null;
    /** Workers whose attributes match today. Who was free at the time is not known. */
    matchingWorkers: number;
  }[];
}

/** Past tasks that take the same route before and the same route after. */
export interface PastGroup {
  /** `first`: another queue or other workers from the start. `later`: only after the first step. */
  change: 'first' | 'later';
  count: number;
  /** The newest of them. */
  exampleSid: string;
  before: PastRoute;
  after: PastRoute;
}

export interface TryPastResponse {
  generatedAt: string;
  workflowName: string;
  days: number;
  /** Tasks compared: `first` + `later` + `unchanged`. */
  tried: number;
  /** False if the period held more tasks than were compared. */
  complete: boolean;
  first: number;
  later: number;
  unchanged: number;
  /** Tasks with a difference, `first` before `later`, largest first. */
  groups: PastGroup[];
  hiddenGroups: number;
  newFindings: LintFinding[];
}

// ---------------------------------------------------------------------------------------------
// /routing-gaps: what the tasks of the last days needed, against who can do it today

/** Tasks that needed the same thing, which at most two workers can do. */
export interface GapGroup {
  tasks: number;
  /** Of these, canceled before anyone accepted them. */
  canceled: number;
  workflowName: string;
  /** Null for the default filter. */
  filterName: string | null;
  /** Each step a task could go through, with its rule for workers and the task's values filled in. */
  steps: { queueName: string; rule: string | null; matchingWorkers: number }[];
  /** Everyone who matches at least one step. */
  workers: string[];
  /** The newest of them. */
  exampleSid: string;
}

/** One thing a step cannot do without, e.g. `skills HAS "billing"`. */
export interface SkillDemand {
  attribute: string;
  op: '==' | 'HAS' | 'CONTAINS' | 'IN' | '>=' | '<=' | '>' | '<';
  value: JsonValue;
  /** Tasks with a step that asks for it. */
  tasks: number;
  workers: number;
}

export interface GapsResponse {
  generatedAt: string;
  days: number;
  /** Tasks counted. */
  tasks: number;
  /** False if the period held more tasks than were counted. */
  complete: boolean;
  /** Tasks of workflows that no longer exist or can't be read; not in `tasks`. */
  leftOut: number;
  /** Tasks nobody can take today, only one worker can take, or two. */
  reach: { nobody: number; one: number; two: number };
  /** Fewest workers first, then most tasks. */
  groups: GapGroup[];
  hiddenGroups: number;
  /** Most tasks per worker first. */
  skills: SkillDemand[];
  hiddenSkills: number;
}

// ---------------------------------------------------------------------------------------------
// /routing-map: one workflow as a picture, with the tasks waiting at every step

export interface MapStep {
  /** Null if the queue does not exist. */
  queueName: string | null;
  /** Workers in the queue, and those of them in an available activity. */
  workers: number;
  availableWorkers: number;
  /** The step's own rule for workers. */
  rule: string | null;
  skipIf: string | null;
  timeoutSeconds: number | null;
  /** Tasks on this step now. */
  waiting: number;
  oldestSeconds: number | null;
}

export interface MapFilter {
  name: string;
  isDefault: boolean;
  expression: string | null;
  steps: MapStep[];
}

export interface WorkflowMapResponse {
  generatedAt: string;
  workflowName: string;
  /** In the order TaskRouter tries them; the default filter, if any, is last. */
  filters: MapFilter[];
  /** Tasks waiting in this workflow, and those of them that are on none of its steps. */
  waiting: number;
  elsewhere: number;
  /** More tasks are waiting than were counted. */
  hasMore: boolean;
}
