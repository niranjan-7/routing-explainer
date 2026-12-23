# After installing

To install Routing Explainer, follow
[Add it to your Flex account](../README.md#add-it-to-your-flex-account) in the README. This page covers
what comes after.

## Optional: sample tasks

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
