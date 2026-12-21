// `npm start`: runs Flex locally with this plugin, on port 3100 (or PORT).
// Calls flex-plugin's start script directly because its launcher loses the quotes in the JSON
// argument on Windows, and gives it a private plugin registry so ~/.twilio-cli is not modified.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

require('./link-deps');
const name = require('../package.json').name;
const dir = path.join(__dirname, '..');
const port = process.env.PORT || '3100';

const home = path.join(os.tmpdir(), 'routing-explainer-flex-home');
const registry = path.join(home, '.twilio-cli/flex');
fs.mkdirSync(registry, { recursive: true });
fs.writeFileSync(path.join(registry, 'plugins.json'), JSON.stringify({ plugins: [{ name, dir }] }));
// Normally written by the Twilio CLI; the dev server crashes after its first compile without it.
fs.writeFileSync(
  path.join(registry, 'locallyRunningPlugins.json'),
  JSON.stringify({ plugins: [name], loadedPlugins: [name] }),
);

const script = require.resolve('@twilio/flex-plugin-scripts/dist/scripts/start.js');
const config = JSON.stringify({ [name]: { port: Number(port) } });
// The dev server quits when its stdin closes, so without a terminal give it a pipe that stays open.
const stdin = process.stdin.isTTY ? 'inherit' : 'pipe';
spawn(
  process.execPath,
  [script, '--name', name, '--plugin-config', config, '--port', port, '--run-script'],
  {
    cwd: dir,
    stdio: [stdin, 'inherit', 'inherit'],
    env: { ...process.env, HOME: home, USERPROFILE: home },
  },
).on('exit', (code) => process.exit(code ?? 1));
