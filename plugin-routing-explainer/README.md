# Routing Explainer plugin (M5)

A Flex UI 2.x plugin (Twilio Paste only) for supervisors and admins: pick a waiting task or paste a
task SID, and see why it is not routing. All TaskRouter calls go through the Functions in
`serverless/`; the plugin holds no API keys and sends only the Flex token.

## What it adds

- A **Routing Explainer** side-nav item with the explainer view (verdict, task summary, filter
  trace, routing steps, worker matrix, "Verify against TaskRouter" panel, waiting-task list).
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

## Not verified yet

- The plugin has **not been run inside a real Flex instance**: the extension points
  (`SideNav.Content`, `TaskCanvasHeader`, `Supervisor.TaskCanvasHeader`, `ViewCollection`) and the
  `SideLink` icon rendering are written from the Flex UI 2.x docs only.
- `flex-plugin build` fails in this npm-workspaces checkout (`Cannot find module
'webpack/lib/LoaderTargetPlugin'`, a hoisting problem in `@twilio/flex-plugin-scripts`). The
  Twilio CLI is not installed here, so the spec's `flex:plugins:create` scaffold was not used.
  Resolve in M6 when deploying to a dev account (likely by building from a standalone copy).
