# Serverless Functions

## `/routing-report` (M3)

`POST { Token, taskSid }` returns a `RoutingReport` (see `src/types.ts`, shared with the plugin).

- `Token` is the Flex JWE token; it is validated with `twilio-flex-token-validator` and the user
  must have the `supervisor` or `admin` role. Errors come back as `{ error: { code, message } }`
  with supervisor-friendly text (401 no token, 403 bad token or role, 400 bad SID, 422 unknown task).
- Read-only: it only fetches and lists TaskRouter resources.
- Privacy: only worker and task attributes referenced by the workflow and queue expressions are
  returned, plus worker friendly names.
- Speed: channel capacity is looked up only for workers that already pass the expressions and are
  in an available activity, with at most 10 requests in flight.

### Layout

| File                          | Role                                                          |
| ----------------------------- | ------------------------------------------------------------- |
| `functions/routing-report.ts` | Thin Twilio Function wrapper (CORS, token validation)         |
| `src/handler.ts`              | Auth, role check, error mapping                               |
| `src/fetch.ts`                | TaskRouter reads (pagination, concurrency limit)              |
| `src/report.ts`               | Pure report builder: filters, targets, worker matrix, verdict |
| `src/types.ts`                | Response types shared with the plugin                         |

The Functions are bundled with esbuild (`npm run build -w serverless`) so the `expr` package and
local imports ship inside each Function.

### Run locally

```
cp .env.example .env     # ACCOUNT_SID / AUTH_TOKEN and TWILIO_WORKSPACE_SID of the DEMO workspace
npm run start -w serverless
```

During development point `TWILIO_WORKSPACE_SID` only at the workspace created by
`scripts/seed-demo.ts`.

### Deploy

`npm run deploy -w serverless` uploads the bundled Functions and `TWILIO_WORKSPACE_SID` as the
`routing-explainer` service. The URLs are public, but every request needs a valid Flex token with
the `supervisor` or `admin` role.

## `/routing-verify` (M4)

`POST { Token, taskSid, probes? }` asks TaskRouter the same questions our evaluator answers, and diffs
the worker lists. Same auth as `/routing-report`. It uses the Workers list filters, read-only:

| Check                  | TaskRouter question                                                                                            | Compared with                              |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `queue_target_workers` | `TargetWorkersExpression` = the queue's `target_workers`                                                       | workers our evaluator matches to the queue |
| `queue_membership`     | `TaskQueueSid` = the queue                                                                                     | same set                                   |
| `target_expression`    | `TargetWorkersExpression` = the step's expression, `task.x` replaced by the task's value and `worker.` dropped | workers passing our target expression      |
| `availability`         | `Available=true`                                                                                               | workers in an available activity           |

The Workers filter has no task context, so task values are inlined as literals:
`task.required IN worker.languages` is sent as `"es" IN languages`. If a task value is missing or is
not a single value, that check is reported as `not_verifiable`. Each result lists `onlyOurs` and
`onlyTwilio` workers, or `twilio_rejected` if TaskRouter refuses the expression.

**Probes** (`probes: "true"`) run a fixed set of worker-only expressions through both sides to settle
the behaviours the docs leave open: missing attributes, type mismatches, case rules, precedence,
prefix `NOT`, and the `>-` and `<-` operators the TaskQueue docs mention. They never affect the main
verdict. Run them once on a dev workspace and update `packages/expr` for anything that disagrees.

## `/routing-timeline` (M6)

`POST { Token, taskSid }` returns the task's TaskRouter events as `{ events, note }`, oldest first,
read-only, same auth. Source: https://www.twilio.com/docs/taskrouter/api/event (events kept 30 days;
a `StartDate` older than 30 days is a 400, so we ask for the last 29) and
https://www.twilio.com/docs/taskrouter/api/event/reference (event types). Unverified: result order
(we sort), `event_data` key names for queue/reservation events (we try `task_queue_sid`,
`worker_sid`; names are simply omitted if absent), and whether Events are on by default.

## `/routing-lint` (M8)

`POST { Token }` checks every workflow and queue for mistakes, without looking at one task. Read-only,
same auth. It reads all workflows, queues, activities and workers, plus up to 200 current tasks to
learn which task attributes exist; only attribute names and suggested spellings are returned.

| Finds                                                                      | Certainty                 |
| -------------------------------------------------------------------------- | ------------------------- |
| Filters that contradict themselves, or that an earlier filter fully covers | certain                   |
| Steps after one with no timeout and no `skip_if`                           | certain                   |
| Steps that clash with their queue (certain) or their filter (possible)     | mixed                     |
| Unknown queues or activities, filters without steps, no default filter     | certain                   |
| Queues and steps no worker matches right now                               | certain, but only for now |
| Unreadable expressions, unprefixed attributes, likely misspellings         | possible                  |

`src/logic.ts` does the reasoning. It stays silent when it can't be sure, so a clean result does not
prove a workflow is right. A covered filter is not reported if the last step of the earlier one has a
`skip_if`, the only way on to a later filter (see below).

## `/routing-whatif` (M9)

`POST { Token, taskSid, changes }` returns the report twice, as `{ before, after, notes }`: from one
reading of TaskRouter, without and with pretend `changes` (JSON text, `WhatIfChanges` in
`src/types.ts`): a worker's attributes, activity, or capacity and availability on the task's channel,
and the task's attributes. Nothing is written to TaskRouter. Same auth. With changed task attributes
the task is treated as if it entered the workflow now. It shows who could take the task, not whom
TaskRouter would pick. `npm run check:whatif -w scripts` compares predictions with a real change to a
demo worker, then puts the worker back.

## `/routing-overview` (M10)

`POST { Token }` says why every waiting task is waiting: one `cause` per task plus the same verdict as
its report. Read-only, same auth. The workspace is read once for all tasks.

| Limit                            | Beyond it                                                      |
| -------------------------------- | -------------------------------------------------------------- |
| The 200 oldest waiting tasks     | `hasMore` is true                                              |
| Capacity lookups for 300 workers | tasks that depend on the others are `not_checked`, not guessed |

If workers are held back for different reasons, the one closest to being solved is the cause: busy
before channel off, before not available, before no match.

## `/routing-suggest` (M11)

`POST { Token, taskSid }` returns up to 5 changes to one worker that would let that worker take the
task: go available, more capacity, accept the channel, or new attribute values worked out from the
expressions. Each is run through "what if" first and dropped if it doesn't work. Attribute changes are
only suggested if nothing simpler works, and then as few as possible. Nothing is saved. Same auth.
It does not suggest changes to the task or the workflow. `npm run check:live -w scripts -- --suggest`
re-checks every suggestion for the demo tasks on fresh data.

## `/routing-finished` and `/routing-history` (M12)

`POST { Token }` lists the 50 latest finished tasks. `POST { Token, taskSid }` rebuilds what happened to
one: the steps it went through, who it was offered to, and every worker at the moment that decided it.
Read-only, same auth, up to 30 days back (we ask for 29). It works after TaskRouter has deleted the
task, and after the workflow was changed or deleted, because it uses only TaskRouter Events.

| What                                                           | Where it comes from                       |
| -------------------------------------------------------------- | ----------------------------------------- |
| Filter, step and queue rules, task attributes, offered workers | recorded in the task's own events         |
| Other workers' activity and attributes at that moment          | worked back from worker events, see below |
| How busy a worker was                                          | not recorded; the answer says so          |

Each other worker's state is `recorded` (an event shows it), `unchanged` (nothing changed since) or
`guess` (it changed, and no event shows the old value). The summary says "probably" if it rests on a
guess. Worker events are read workspace-wide, so the number of requests hardly depends on team size.
On a very busy workspace these lists are cut at 1000 events each, and more workers become guesses.

## `/routing-workflows` and `/routing-tryworkflow` (M14)

`POST { Token }` lists every workflow with its saved configuration, and the queue names.
`POST { Token, workflowSid, configuration }` compares that edited `configuration` (JSON text) with the
saved one for up to 200 tasks waiting in the workflow. Read-only, same auth, nothing is saved.

Both sides treat each task as if it entered the workflow now, so every difference is the edit. Per task,
`change` is `now` (other queue or workers straight away), `later` (only if it keeps waiting) or `none`.
`newFindings` holds mistakes the linter finds in the edited workflow but not in the saved one.

Saving a workflow leaves waiting tasks where they are, unless the update sets
[`ReEvaluateTasks`](https://www.twilio.com/docs/taskrouter/api/workflow). Confirmed live on 2026-12-23;
re-evaluating while saving identical rules moved nothing. `npm run check:workflow -w scripts` saves an
edit to the demo workflow for real, compares TaskRouter's queues with the prediction, and puts it back.

## `/routing-trypast` (M15)

`POST { Token, workflowSid, configuration, days }` tries the edited workflow on tasks that entered it in
the last 1, 7 or 29 `days`, from their `task.created` events. Read-only, same auth. Tasks that change in
the same way are returned as one group with a count and one example.

- It compares the list of steps each task could go through and the workers whose attributes match
  **today**. Availability at the time is not known, so nothing depends on it.
- The period is read in 8 parts of at most 500 tasks each. `complete` is false if a part was cut off or
  comparing took longer than 4 seconds.
- Observed live on 2026-12-23: the event holds the attributes the task was created with, and new events
  can take about half a minute to appear.

`npm run check:workflow -w scripts` also compares this with the first step TaskRouter recorded for past
demo tasks.

## `/routing-gaps` (M16)

`POST { Token, days }` compares what tasks of the last 1, 7 or 29 `days` needed with the workers there are
today, over all workflows. Read-only, same auth. Same source and limits as `/routing-trypast`.

- `groups`: tasks that at most two workers can take, at any step they could go through. Tasks needing the
  same are counted together, with how many were canceled. TaskRouter only cancels tasks
  [nobody has accepted](https://www.twilio.com/docs/taskrouter/lifecycle-task-state).
- `skills`: each worker attribute and value a step cannot do without, with the tasks that have such a step
  and the workers who have it. Parts of a rule joined by OR are left out, because they leave a choice.
- Every worker counts, available or not. Tasks of deleted workflows are only counted in `leftOut`.

`npm run check:live -w scripts -- --gaps` compares every number of workers with TaskRouter's Workers filter.

## `/routing-map` (M17)

`POST { Token, workflowSid }` returns one workflow as filters and steps, with each queue's workers and the
tasks waiting at every step now. Read-only, same auth. Covers the 200 oldest waiting tasks.

- A task is placed on its step the way its own report does it, so the two always agree.
- `elsewhere` counts tasks on none of the steps, for example after the workflow was changed.

`npm run check:workflow -w scripts` compares tasks, workers and available workers per queue with
TaskRouter's own lists.

## How the current step is chosen

1. Walk the matching filter's targets, adding each `timeout`; the task's age picks the step.
2. A step whose `skip_if` is true AND that has no immediately eligible worker is skipped.
   If that was the last step of its filter, the task goes on to the next matching filter, and
   finally to the default filter.
3. If the last step of a filter times out, TaskRouter cancels the task. The docs
   (https://www.twilio.com/docs/taskrouter/workflow-configuration) say it moves to the next matching
   filter; live TaskRouter does not (tested 2026-12-22 with adjacent filters that both match).
4. TaskRouter's own queue for the task wins if it disagrees, with a warning in the report.

## Unverified

- Whether `workers.available` in `skip_if` counts workers whose activity has `available=true` or
  only the activity literally named "Available" (we use `available=true`).
- Whether worker lists can really come back without attributes, as the docs say. We fall back to
  fetching such workers one by one, but have not seen it happen.
