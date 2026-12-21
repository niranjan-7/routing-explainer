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

## How the current step is chosen

1. Walk the matching filter's targets, adding each `timeout`; the task's age picks the step.
2. A step whose `skip_if` is true AND that has no immediately eligible worker is skipped.
3. TaskRouter's own queue for the task wins if it disagrees, with a warning in the report.

## Unverified (needs a live run)

- Whether `workers.available` in `skip_if` counts workers whose activity has `available=true` or
  only the activity literally named "Available" (we use `available=true`).
- Whether worker list responses include attributes (the docs say they may not; we fall back to a
  per-worker fetch).
- Field names are checked against the twilio@5 SDK types, but nothing has run against live TaskRouter.
- Events-based confirmation of the current queue is not used: `task.taskQueueSid` serves that
  purpose for now. The Events timeline is M6.
