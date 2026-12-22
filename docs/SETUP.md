# Setup

Puts Routing Explainer into your own Flex account. Start with a development account.

You need Node.js 20 or newer, a Twilio Flex account on Flex UI 2.x, and its Account SID and Auth
Token.

## 1. Get the code

```
npm ci
npm test
```

To look at the plugin first, with sample data and no Twilio account:

```
npm run harness -w plugin-routing-explainer    # then open http://localhost:5177
```

## 2. Say which account

```
cp serverless/.env.example serverless/.env
```

Fill in `serverless/.env` (git ignores it):

| Value                  | Where to find it                                                        |
| ---------------------- | ----------------------------------------------------------------------- |
| `ACCOUNT_SID`          | Twilio Console home page of the Flex account                            |
| `AUTH_TOKEN`           | Same place                                                              |
| `TWILIO_WORKSPACE_SID` | Console > TaskRouter > Workspaces. Flex calls it "Flex Task Assignment" |

## 3. Deploy

```
npm run deploy -w serverless                   # the Functions
npm run deploy -w plugin-routing-explainer     # the plugin, turned on for the whole account
```

The first command creates a Twilio Functions service named `routing-explainer`. The second uploads
the plugin and adds it to the active Flex release; plugins that are already active stay on.

Reload Flex. Supervisors and admins see **Routing Explainer** (a magnifying glass) in the side menu.

## 4. Optional: sample tasks

`scripts/README.md` describes demo tasks that are each stuck for a different reason, and how to
remove them again. In a Flex account they go into your existing workspace, so use a development one.

## Update

Pull the new code, raise `version` in `plugin-routing-explainer/package.json` if that version is
already deployed, and run both deploy commands again.

## Remove

1. In Flex, go to Admin > Plugins and turn Routing Explainer off.
2. In the Twilio Console, delete the `routing-explainer` Functions service.

It stores nothing else, and never changes your TaskRouter setup.

## If something goes wrong

| What you see                                    | What to do                                                     |
| ----------------------------------------------- | -------------------------------------------------------------- |
| No magnifying glass in Flex                     | Reload. Check that you have the `supervisor` or `admin` role   |
| "Could not reach the Routing Explainer service" | Deploy the Functions first, then the plugin                    |
| "Your Flex session is not valid"                | Reload Flex. The Functions must be in the same account as Flex |
| "Twilio is rate limiting requests"              | Wait a few seconds and try again                               |
| The plugin deploy says the version exists       | Raise `version` in `plugin-routing-explainer/package.json`     |
