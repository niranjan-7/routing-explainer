# Security

## Reporting a problem

Please don't open a public issue. Use **Report a vulnerability** on the repository's Security tab.

## What it can do

- **The plugin has no credentials.** It sends the signed-in user's Flex token to the Functions.
- **Every Function checks that token** and requires the `supervisor` or `admin` role. The URLs are
  public, so this check is what protects them.
- **The Functions only read.** They run with the account's own credentials, which Twilio supplies.
  Those could do much more than read, so review changes to `serverless/` with that in mind. A
  restricted API key would not help: checking Flex tokens needs the Auth Token anyway.
- **Little data leaves the Functions:** worker names, activities, and only the task and worker
  attributes that your routing rules read. Those can still be personal data if your rules use such
  attributes. Supervisors see all workers, not only their own team.
- **Nothing is stored.** Downloads are made in the browser and sent nowhere.

`serverless/.env` holds your Auth Token on your computer, for deploying. Git ignores it. Don't share
it.
