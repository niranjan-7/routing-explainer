// flex-plugin reads these packages from <plugin>/node_modules, but npm workspaces hoist them to the
// repo root. Link the hoisted copies in (junctions, so no admin rights are needed on Windows).
const fs = require('node:fs');
const path = require('node:path');

const local = path.join(__dirname, '../node_modules');
const root = path.join(__dirname, '../../node_modules');
for (const name of [
  'react',
  'react-dom',
  '@twilio/flex-ui',
  '@twilio/flex-plugin',
  '@twilio/flex-plugin-scripts',
]) {
  const link = path.join(local, name);
  if (fs.existsSync(link)) continue;
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(path.join(root, name), link, 'junction');
}
