# Routing Explainer

**Why isn't this task routing?** A Twilio Flex plugin for supervisors that answers in one click.

![Finding out why a task is stuck, trying a fix, and seeing who took a finished task](docs/demo.gif)

| Tab                 | What it tells you                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Explain a task**  | Which filter matched, which step the task is on, and for every worker the exact reason they can or can't take it. Suggests fixes, and lets you try changes without saving them |
| **Stuck tasks**     | Everything that is waiting, grouped by cause. Tells you in Flex when a task has waited too long                                                                                |
| **Finished tasks**  | Who a task went to and why, up to about 30 days back, with the rules as they were then                                                                                         |
| **Workflow map**    | A workflow drawn as a picture, with the tasks waiting at each step                                                                                                             |
| **Workflow health** | Mistakes in workflows and queues: rules that never match, steps never reached, likely misspellings                                                                             |
| **Skill gaps**      | Which skills your tasks of the last days asked for that few or no workers have, and which tasks nobody can take                                                                |
| **Try a change**    | Edit a copy of a workflow and see which waiting tasks, or tasks from the last 29 days, would go somewhere else, before you save it in Twilio                                   |

![A workflow drawn as rows of filters and steps, with waiting tasks marked](docs/workflow-map.png)

- **It only reads.** Nothing in TaskRouter is ever changed.
- **You can check it.** "Verify" asks TaskRouter the same questions and shows any disagreement.
- **It says when it is guessing.**
- **Reports download** as Markdown, HTML or JSON, without worker names unless you want them.

## Try it without a Twilio account

```
git clone https://github.com/niranjan-7/routing-explainer.git
cd routing-explainer
npm ci
npm run harness -w plugin-routing-explainer    # sample data: http://localhost:5177
```

To check a workflow file for mistakes, on your computer or in GitHub Actions, see
**[packages/check](packages/check/README.md)**.

## Add it to your Flex account

There are two parts, and you need both: the **plugin** that supervisors see, and the **Twilio
Functions** that read TaskRouter for it. One command deploys each; there is nothing to create by hand
in the Twilio Console.

You need Node.js 20.12 or newer and a Twilio account with Flex UI 2.x. Try a development account first.

**1. Get the code**

```
git clone https://github.com/niranjan-7/routing-explainer.git
cd routing-explainer
npm ci
```

**2. Say which account to use**

```
cp serverless/.env.example serverless/.env
```

Open `serverless/.env` and fill in three values. Git ignores this file; never share or commit it.

| Value                  | Where to find it                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------- |
| `ACCOUNT_SID`          | Home page of the Twilio Console, in the account that has Flex                      |
| `AUTH_TOKEN`           | Same place                                                                         |
| `TWILIO_WORKSPACE_SID` | Console > TaskRouter > Workspaces, usually "Flex Task Assignment" (starts with WS) |

**3. Deploy the Twilio Functions**

```
npm run deploy -w serverless
```

This creates a Functions service named `routing-explainer` in your account. It answers only signed-in
Flex users with the `supervisor` or `admin` role.

**4. Deploy the plugin**

```
npm run deploy -w plugin-routing-explainer
```

This finds the Functions from step 3 by itself, uploads the plugin and turns it on **for the whole
account**. Plugins you already use stay on.

**5. Open it**

Reload Flex and click the magnifying glass, **Routing Explainer**, in the side menu.

Updating, removing, sample tasks and fixes for common problems: **[docs/SETUP.md](docs/SETUP.md)**.

## Architecture

```mermaid
flowchart LR
  S[Supervisor in Flex] --> P[Flex plugin<br/>Paste UI]
  P -- "form POST + Flex token" --> F[Twilio Functions]
  F -- validate JWE, supervisor/admin only --> V[twilio-flex-token-validator]
  F -- read only --> TR[(TaskRouter<br/>tasks, queues, workers,<br/>workflow, events)]
  F --- E[packages/expr<br/>expression engine]
  SEED[scripts/seed-demo.ts] -- creates and only touches --> W[(Demo workspace)]
```

| Path                        | What                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| `packages/check`            | The workflow check as a command and a GitHub Action                       |
| `packages/expr`             | Pure TS TaskRouter expression engine with traces and failure explanations |
| `scripts/`                  | `seed-demo.ts`: builds a demo workspace with ten stuck-task scenarios     |
| `serverless/`               | Twilio Functions: read TaskRouter and do the reasoning                    |
| `plugin-routing-explainer/` | Flex UI 2.x plugin (Paste) and a no-Flex browser harness                  |

Details: [expression language](packages/expr/README.md), [Functions](serverless/README.md),
[plugin](plugin-routing-explainer/README.md), [demo tasks](scripts/README.md).

## What has been checked

On a development Flex account in December 2026:

- all ten demo tasks get the right answer, and Verify agrees with TaskRouter on every check;
- "What if" predictions match the report after the same change was really made;
- "Try a change" predicted the queue TaskRouter then chose, for five kinds of task and one edit, and for 26 past tasks the
  first step it had recorded;
- "Skill gaps" counts the same workers as TaskRouter's own worker filter, for all 23 rules and skills in
  the demo tasks;
- "Workflow map" shows the same waiting tasks, workers and available workers per queue as TaskRouter;
- every tab works in hosted Flex UI 2.17, and so do alerts. Their browser
  notification was not tried.

Not checked: large, busy accounts; access as a `supervisor` (only as `admin`); the button on an
agent's own task. Some expression rules are undocumented and were learned by testing; they are
listed in [the expression README](packages/expr/README.md).

## Known limits

- Alerts only appear while Flex is open. Each supervisor or admin with Flex open calls a Function once
  every two minutes, unless they turn alerts off under "Stuck tasks".
- "Skill gaps" counts up to 4,000 tasks, and every worker, also those who are never online.
- "Try a change" covers the 200 oldest tasks waiting in that workflow, or up to 4,000 past ones. For
  past tasks it can't say who was free at the time.
- How busy a worker was in the past is not recorded, so "Finished tasks" can't show it.
- "What if" shows who could take a task, not whom TaskRouter would pick.
- "Stuck tasks" covers the 200 oldest waiting tasks.
- "Verify" can hit TaskRouter's rate limit if used many times in a row.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for security problems.

[MIT licence](LICENSE). Not made or endorsed by Twilio; Twilio and Flex are Twilio's trademarks.
