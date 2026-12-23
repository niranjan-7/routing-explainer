# Routing Explainer plugin

A Flex UI 2.x plugin (Twilio Paste only) for supervisors and admins: pick a waiting task or paste a
task SID, and see why it is not routing. All TaskRouter calls go through the Functions in
`serverless/`; the plugin holds no API keys and sends only the Flex token.

## What it adds

- A **Routing Explainer** side-nav item with the explainer view (verdict, task summary, filter
  trace, routing steps, worker matrix, "Verify against TaskRouter" panel, waiting-task list).
- Tabs for **stuck tasks**, **finished tasks** and **workflow health**, and under a waiting task
  **What if** with suggested fixes.
- A **Workflow map** tab: one row per filter, its steps, what moves a task on, and where tasks wait.
- A **Skill gaps** tab: skills that tasks asked for against the workers who have them, and tasks that
  two workers or fewer can take.
- A **Try a change** tab: edit a copy of a workflow (`src/workflow.ts`), see which waiting or past
  tasks would be routed differently, and copy the result as JSON. It cannot save to Twilio.
- **Alerts** (`src/alerts.ts`) when a pending task is older than a limit, 10 minutes unless changed under
  "Stuck tasks": a bar in Flex, and a browser notification if Flex is in the background and the browser
  allows it. "Show why" opens the task, or the stuck tasks if there are several.
  - Runs in the browser every 2 minutes, less often while the service fails. The regular check is one
    `/routing-tasks` call; `/routing-overview` is only called when there is something new to report.
  - Each task is reported once until Flex is reloaded. The setting is kept per browser.
- **Download** of a report or history (`src/export.ts`): Markdown, HTML or JSON, made in the browser.
  Worker names and SIDs are replaced everywhere, also inside clauses and attributes, unless you
  untick "Hide worker names". Other task attributes are kept.
- A **Timeline** of the task's TaskRouter events (`/routing-timeline`).
- A **Why isn't this routing?** button on the task canvas header (agent view and Teams view).
- Nothing at all for users without the `supervisor` or `admin` role (the Functions check again).

## Configure

```
cp .env.example .env                       # FLEX_APP_SERVERLESS_URL=https://<your-functions-domain>
cp public/appConfig.example.js public/appConfig.js   # git-ignored; DEV Flex account only
```

## Try it without Flex (harness)

```
npm run harness -w plugin-routing-explainer    # http://localhost:5177/?task=chatCapacityFull
```

Renders the real `ExplainerView` with Paste against reports produced by the real report builder
from the seeded demo plan (tasks: `noSkillMatch`, `allOffline`, `chatCapacityFull`, `wrongChannel`,
`backlog`). Verify is not available there.

## Tests

`npm test -w plugin-routing-explainer`: format and matrix helpers, the API client, and view tests
that render all five scenarios from real `buildReport` output.

## Run it in Flex locally

```
npm run start -w serverless                    # Functions on the port in FLEX_APP_SERVERLESS_URL
npm start -w plugin-routing-explainer          # Flex on http://localhost:3100 (or PORT)
```

For the Functions, `serverless/.env` must name the workspace to explain. An account without SSO signs in with "Log in with Twilio".
`tools/start.js` works around `flex-plugin start` problems on Windows and leaves `~/.twilio-cli` alone.

## Deploy

```
npm run deploy -w serverless                   # Functions, as the "routing-explainer" service
npm run deploy -w plugin-routing-explainer     # build, upload, and turn on in Flex
```

Both use the account in `serverless/.env`. Bump `version` in `package.json` before each plugin deploy.
Other active plugins stay on. To undo, release the previous configuration (printed at the end) or
turn the plugin off in Flex under Admin > Plugins.

## Paste version

Keep `@twilio-paste/core` 15 and `icons` 9: the versions Flex UI 2.19 uses itself and Twilio
recommends for plugins (https://www.twilio.com/docs/flex/developer/ui/use-paste-with-a-plugin; core
18 is the documented maximum).

## Known limits

- The button on an agent's own task canvas has not been tried in Flex; the Teams view one has.

## Build

`npm run build -w plugin-routing-explainer` writes `build/plugin-routing-explainer.js`. Three things
make `flex-plugin` 7 work in this npm-workspaces repo:

- `webpack@4.47.0` is a root dev dependency; otherwise npm hoists webpack 5, which its plugins reject.
- `tools/link-deps.js` (runs automatically) links the hoisted packages it reads from
  `<plugin>/node_modules`.
- `webpack.config.js` transpiles Paste, whose `?.`/`??` syntax webpack 4 cannot parse.

If a build ever dies with "heap out of memory", suspect a normal compile error: flex-plugin's error
printer recurses forever on some webpack messages.
