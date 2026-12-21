// `npm run deploy -w serverless`: uploads the bundled Functions as the "routing-explainer" service.
// Deploys from dist/ with its own package.json, because Twilio would try to npm-install this
// workspace's local packages (they are already bundled in). twilio-run never uploads ACCOUNT_SID or
// AUTH_TOKEN from .env; only TWILIO_WORKSPACE_SID is sent.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const version = require('twilio/package.json').version;

// Only what the Functions read: other values in .env must not leave this machine.
const env = fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/);
const wanted = env.filter((l) => /^(ACCOUNT_SID|AUTH_TOKEN|TWILIO_WORKSPACE_SID)=/.test(l));
const envFile = path.join(dist, '.env');
fs.writeFileSync(
  path.join(dist, 'package.json'),
  JSON.stringify({
    name: 'routing-explainer',
    version: '0.0.0',
    dependencies: { twilio: version },
  }),
);
fs.writeFileSync(envFile, wanted.join('\n'));
try {
  const run = spawnSync(
    process.execPath,
    [
      require.resolve('twilio-run/bin/twilio-run.js'),
      'deploy',
      ...['--cwd', dist, '--env', '.env', '--functions-folder', 'functions', '--no-assets'],
      ...['--service-name', 'routing-explainer', '--environment', 'dev', '--runtime', 'node22'],
      '--override-existing-project',
    ],
    { cwd: dist, stdio: 'inherit' },
  );
  process.exitCode = run.status ?? 1;
} finally {
  fs.rmSync(envFile);
}
