# Routing Explainer — Twilio Flex Supervisor Plugin

> The original design. [README.md](README.md) describes what was built.

> "Why isn't this task routing?" — answered in one click.

## 1. Problem

When a TaskRouter task sits in `pending` forever, or never reaches the agent
someone expects, the debugging today is manual:

1. Open the task in Console and read its attributes.
2. Open the Workflow JSON and work out which filter matched.
3. Open each target's TaskQueue and read its `target_workers` expression.
4. Open each worker and compare their attributes, activity and channel capacity.
5. Work out which target step the task is on, based on its age and timeouts.

This takes 15–30 minutes and is easy to get wrong. The plugin does all of it
automatically and shows the answer visually.

## 2. Goal / definition of done

A supervisor opens a pending (or reserved/assigned) task in Flex and sees:

- **Filter trace:** each Workflow filter in order, with ✅/❌ for whether the
  task matched it and *which sub-expression* failed. The matched filter is
  highlighted (or `default_filter` if none matched).
- **Target trace:** for the matched filter, each target in order. For each one:
  queue name, the combined worker expression (queue `target_workers` AND target
  `expression`), `skip_if`, timeout, and whether the task is currently on this
  step, has passed it, or hasn't reached it yet.
- **Worker matrix:** every worker in the workspace × each target, with the
  reason they are or aren't eligible:
  - ❌ expression failed → show the failing clause, e.g.
    `skills HAS "billing"` → worker.skills = `["sales"]`
  - ❌ activity not available (show activity name)
  - ❌ no capacity on the task's channel (`assigned/configured`)
  - ❌ channel unavailable for this worker
  - ✅ eligible
- **Verdict line:** a plain-English summary, e.g. *"0 workers can take this
  task. 3 match the expression but are Offline; 2 are at chat capacity."*
- **Timeline** (stretch): the task's TaskRouter events (queue entered, moved,
  reservation created/rejected/timed out) as a vertical timeline.
- **Verify button:** cross-checks our evaluator against Twilio's own
  evaluation (see §5.3) and flags any disagreement.

Non-goals (v1): editing workflows, reassigning tasks, Flex Insights data.

## 3. Architecture

```
┌──────────────────────────┐    Flex JWE token     ┌──────────────────────────┐
│ Flex UI plugin (React)   │ ───────────────────▶  │ Twilio Serverless        │
│ plugin-routing-explainer │                       │  /routing-report         │
│  - Explainer view        │ ◀──── JSON report ─── │  /routing-verify         │
│  - TaskCanvas button     │                       │  (token + role check)    │
└──────────────────────────┘                       └────────────┬─────────────┘
                                                                │ TaskRouter REST
                                                   ┌────────────▼─────────────┐
                                                   │ @routing-explainer/expr  │
                                                   │  tokenizer → parser →    │
                                                   │  AST → traced evaluator  │
                                                   └──────────────────────────┘
```

- **No API keys in the plugin.** All TaskRouter calls happen in Functions.
- The evaluator is a **pure TypeScript package** with no Twilio dependency, so
  it's fully unit-testable and is the centrepiece of the project.

## 4. Repo layout

```
routing-explainer/
├── SPEC.md                      ← this file
├── CLAUDE.md                    ← conventions for Claude Code
├── packages/
│   └── expr/                    ← expression engine (pure TS, Jest)
│       ├── src/tokenizer.ts
│       ├── src/parser.ts        ← recursive descent → AST
│       ├── src/evaluate.ts      ← evaluate(ast, ctx) → { result, trace }
│       ├── src/explain.ts       ← trace → human-readable failing clause
│       └── test/
├── serverless/                  ← Twilio Functions (twilio-run)
│   ├── functions/routing-report.ts
│   ├── functions/routing-verify.ts
│   └── functions/lib/report.ts  ← builds the report from API data
├── plugin-routing-explainer/    ← Flex plugin (Flex UI 2.x, TypeScript, Paste)
│   └── src/
│       ├── RoutingExplainerPlugin.tsx
│       ├── views/ExplainerView.tsx
│       ├── components/FilterTrace.tsx
│       ├── components/TargetTrace.tsx
│       ├── components/WorkerMatrix.tsx
│       └── components/Timeline.tsx
└── scripts/
    └── seed-demo.ts             ← creates a demo workspace with broken scenarios
```

## 5. Components

### 5.1 Expression engine (`packages/expr`) — build first

TaskRouter uses one expression language for workflow filter expressions,
target expressions, `skip_if` and TaskQueue `target_workers`.

**Must support** (verify the full operator list against the current TaskRouter
docs before implementing, and add anything missing):

- Comparison: `==`, `=`, `!=`, `>`, `>=`, `<`, `<=`
- Collections/strings: `HAS`, `CONTAINS`, `IN`, `NOT IN`
- Boolean: `AND`, `OR`, parentheses (case-insensitive keywords)
- Literals: strings (single and double quotes), numbers, booleans, arrays
  `["a","b"]`, and `1==1` style constants
- Identifiers with dot paths: `skills`, `routing.skills`, `task.language`,
  `worker.languages`
- Context rules:
  - Filter expression → bare identifiers refer to **task** attributes
  - Target / `target_workers` → bare identifiers refer to **worker**
    attributes; `task.x` refers to the task; `worker.x` is explicit
  - `skip_if` → `workers.available` and similar (check docs for supported
    variables)
- Missing attributes evaluate like TaskRouter does and never throw: a missing
  attribute equals only another missing one, so `gone != "x"` is **true**;
  every other comparison with it is false. (Observed live, December 2026; full
  rules in `packages/expr/README.md`, rechecked by the verify endpoint.)

**API:**

```ts
parse(expr: string): Ast                       // throws ParseError with position
evaluate(ast: Ast, ctx: EvalContext): {
  result: boolean;
  trace: TraceNode;   // every node: { node, value, children }
}
explainFailure(trace: TraceNode): string[]     // smallest failing clauses
```

`explainFailure` should return the *leaf* comparisons that made the overall
expression false. Example: for `A AND (B OR C)` where A is true and B, C are
false, it returns B and C with their actual values.

**Tests:** table-driven Jest tests, 60+ cases, including operator precedence
(`AND` binds tighter than `OR`), nested paths, arrays, type mismatches, missing
attributes, and quoting edge cases. Target 95%+ coverage on this package.

### 5.2 `/routing-report` Function

Input: `{ Token, taskSid }`. Steps:

1. Validate the Flex token with `twilio-flex-token-validator`. Reject unless
   the user has the `supervisor` or `admin` role.
2. Fetch: the task, its workflow (parse `configuration` JSON), all TaskQueues
   referenced by the workflow, all workers (paginate), each worker's
   WorkerChannels, and activities.
3. Work out the filter trace: first filter whose `expression` matches wins,
   otherwise `default_filter`.
4. For the matched filter, work out the target trace: the combined worker
   expression per target, and the current step based on task age
   (`date_created`) vs cumulative `timeout`s. Also use TaskRouter Events for
   the task, if available, to confirm the actual current queue.
5. Build the worker matrix (§2). Eligibility = expression ✅ AND activity
   available AND the channel for the task's `task_channel_unique_name` is
   available with spare capacity.
6. Also flag queue-level problems: queue has 0 workers in total, a backlog of
   older tasks ahead (show position), `max_reserved_workers`, and a task
   channel mismatch.
7. Return a typed `RoutingReport` JSON. Shape is shared between the Function
   and the plugin via a `types.ts`.

Performance: cache workers + channels in memory per invocation, and use
`Promise.all` with a concurrency limit of about 10. Must handle 500 workers
in under 10 seconds.

Privacy: only return the worker attributes referenced by the expressions, plus
the friendly name. Never return the full attribute blobs.

### 5.3 `/routing-verify` Function (the trust feature)

For each target, call the Workers list endpoint with the
`TargetWorkersExpression` filter (and `TaskQueueSid` where relevant). This
gives Twilio's own answer for which workers match. Diff it against our
evaluator's list and return the disagreements. The UI shows "✅ Evaluator
agrees with TaskRouter" or the list of disagreements.

This is how we prove the parser is right, and it's a great demo talking point.

### 5.4 Flex plugin

- Create it with `twilio flex:plugins:create plugin-routing-explainer --install --typescript`.
- Flex UI 2.x and Twilio Paste components only. No other UI libraries.
- Only show the plugin to supervisors and admins
  (`manager.user.roles`).
- Entry points:
  1. A SideNav item → **Routing Explainer** view with a task SID input and a
     list of currently pending tasks for the workspace
  2. A button on the task canvas / Teams view task → opens the view for that
     task
- Views: FilterTrace, TargetTrace, WorkerMatrix (sortable, with a filter
  "show only ✅ / only near-misses"), a Verdict banner, and the Verify button.
- Loading, error and empty states for everything. Show Function errors in
  plain English.
- Call Functions with the token from
  `manager.store.getState().flex.session.ssoTokenPayload.token`.

### 5.5 Demo seed script

`scripts/seed-demo.ts` creates a separate demo workspace. A Flex account allows
only one workspace, so there `--into-workspace=WS…` adds the demo to the
existing one instead, with the owner's OK. Every item is then prefixed
`rxdemo_`, and nothing that was already there is changed or deleted. It creates:

- Workers: varied `skills`, `languages`, `level`, and different activities and
  capacities
- A workflow with 3 filters, multi-step targets with timeouts and a `skip_if`
- 5 tasks, each stuck for a different reason: no skill match, everyone
  offline, chat capacity full, wrong task channel, and stuck behind a backlog
- A `--teardown` flag that deletes everything it created, and nothing else

## 6. Milestones (stop for review after each)

| # | Milestone | Done when |
|---|-----------|-----------|
| M0 | Scaffold monorepo, CLAUDE.md, lint/format, CI (GitHub Actions: lint + test) | `npm test` runs green on an empty suite |
| M1 | Expression engine + 60+ tests | Coverage ≥95%; README section with grammar |
| M2 | Seed script for a demo workspace | Five broken tasks exist and can be torn down |
| M3 | `/routing-report` Function + local `twilio-run` testing | Correct report for all five seeded tasks |
| M4 | `/routing-verify` | Zero disagreements on the seeded workspace |
| M5 | Flex plugin UI | Supervisor can diagnose all five tasks in the UI |
| M6 | Timeline (TaskRouter Events), polish, README with GIF, architecture diagram | Deployed to a dev Flex account |
| M8 | Workflow linter: `/routing-lint` and a "Workflow health" tab | Finds planted mistakes, and calls nothing in the demo workflows a certain error |
| M9 | "What if" mode: change a worker or the task without saving, compare before and after | Matches a real report once the same change is made live |
| M10 | Stuck-task overview: waiting tasks grouped by cause | Correct cause for all seeded tasks |
| M11 | Suggested fix: small changes that would make the task route, tried through "what if" | Every suggestion makes the worker eligible when re-checked |
| M12 | Finished tasks, rebuilt from TaskRouter Events | Clearly separates recorded facts from guesses |
| M7 | Last: open-source release and report download (Markdown, JSON, HTML) | History audited, licence added, repo ready to publish |
| M13 | Workflow check for the command line and GitHub Actions | Finds planted mistakes from a file alone, and passes a good workflow |
| M14 | Try a workflow change. Edit a filter or step on screen and see which waiting tasks would route differently, before saving it in Twilio. Nothing is written to TaskRouter | Predictions match real reports once the same change is made to a demo workflow |
| M15 | "Try a change" on past tasks: the same edit against tasks of the last 1, 7 or 29 days, from TaskRouter Events | First steps match those TaskRouter recorded for past demo tasks |
| M16 | Skill gaps: what tasks of the last 1, 7 or 29 days needed, against the workers there are | Worker counts match TaskRouter's own worker filter |
| M17 | Workflow map: a workflow as a picture, with the tasks waiting at each step | Tasks and workers per queue match TaskRouter's own lists |
| M18 | Stuck-task alerts inside Flex, with the reason; nothing leaves Twilio | A demo task that waits too long raises one alert, which opens its explanation |

## 7. Engineering rules

- TypeScript strict mode everywhere.
- Secrets only in `serverless/.env` (git-ignored). Provide `.env.example`.
- No real customer data, ever. Develop on a personal or dev Flex account only.
- Every Twilio API assumption (operators, Events availability, retention,
  variables available in `skip_if`) gets checked against current docs. Note
  the source in a code comment.
- Small commits, one milestone per branch, PR descriptions that explain the
  "why".

## 8. Stretch ideas

- "What if" mode: edit a worker's attributes in the UI, then re-run the
  evaluation without saving anything
- Workflow linter: unreachable filters, targets pointing at empty queues,
  expressions that reference attributes no task or worker has
- Export the report as Markdown, to paste into a support ticket
