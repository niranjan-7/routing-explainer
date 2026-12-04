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
