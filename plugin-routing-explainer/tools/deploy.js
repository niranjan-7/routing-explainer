// `npm run deploy -w plugin-routing-explainer`: builds the plugin, uploads it, and turns it on.
// Bump "version" in package.json first: a version that was already deployed is refused.
// Reads the account from serverless/.env. Plugins already active in Flex stay active: a release
// replaces the whole list, so we copy the current one and add ours.
// https://www.twilio.com/docs/flex/developer/plugins/api/release-guide
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const twilio = require('twilio');

process.loadEnvFile(path.join(__dirname, '../../serverless/.env'));
const { ACCOUNT_SID, AUTH_TOKEN } = process.env;
const { name, version, description } = require('../package.json');
const dir = path.join(__dirname, '..');
const client = twilio(ACCOUNT_SID, AUTH_TOKEN);

const orNull = (e) => {
  if (e.status === 404) return null;
  throw e;
};

async function environment(serviceName, uniqueName) {
  const service = await client.serverless.v1.services(serviceName).fetch();
  const all = await client.serverless.v1.services(service.sid).environments.list();
  const found = all.find((e) => e.uniqueName === uniqueName);
  if (!found) {
    const names = all.map((e) => e.uniqueName).join(', ');
    throw new Error(`No "${uniqueName}" environment in "${serviceName}" (found: ${names}).`);
  }
  return found;
}

function flexPlugin(script, args, env = {}) {
  const run = spawnSync(
    process.execPath,
    [
      require.resolve(`@twilio/flex-plugin-scripts/dist/scripts/${script}.js`),
      ...args,
      '--run-script',
    ],
    { cwd: dir, stdio: 'inherit', env: { ...process.env, ...env } },
  );
  if (run.status !== 0) throw new Error(`flex-plugin ${script} failed`);
}

async function main() {
  const flex = client.flexApi.v1;
  if (await flex.plugins(name).pluginVersions(version).fetch().catch(orNull)) {
    throw new Error(`${name}@${version} is already deployed. Bump the version in package.json.`);
  }
  const functions = await environment('routing-explainer', 'dev-environment');

  require('./link-deps');
  // .env usually points at local Functions and beats real environment variables; flex-plugin only
  // lets a `.<profile>.env` file override it.
  const url = `https://${functions.domainName}`;
  const envFile = path.join(dir, '.deploy.env');
  fs.writeFileSync(envFile, `FLEX_APP_SERVERLESS_URL=${url}\n`);
  try {
    flexPlugin('build', [], { TWILIO_PROFILE: 'deploy' });
  } finally {
    fs.rmSync(envFile);
  }
  const bundle = fs.readFileSync(path.join(dir, 'build', `${name}.js`), 'utf8');
  if (!bundle.includes(url) || bundle.includes('//localhost')) {
    throw new Error(`The build does not point at ${url}. Nothing was uploaded.`);
  }
  flexPlugin('deploy', ['version', version], {
    TWILIO_ACCOUNT_SID: ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: AUTH_TOKEN,
    SKIP_CREDENTIALS_SAVING: 'true', // otherwise it stores the token in the OS keychain
    FLEX_PLUGINS_CLI: 'true', // no interactive questions
    CI: 'true',
  });

  // flex-plugin uploads to the "default" service, in an environment named after the plugin.
  const assets = await environment('default', name);
  if (!(await flex.plugins(name).fetch().catch(orNull))) {
    await flex.plugins.create({ uniqueName: name, friendlyName: 'Routing Explainer', description });
  }
  const added = await flex.plugins(name).pluginVersions.create({
    version,
    pluginUrl: `https://${assets.domainName}/plugins/${name}/${version}/bundle.js`,
    private: true, // the upload is protected; Flex answers 403 if this is missing,
  });

  const active = await flex.pluginReleases('Active').fetch().catch(orNull);
  const current = active
    ? await flex.pluginConfigurations(active.configurationSid).plugins.list()
    : [];
  const kept = current.filter((p) => p.uniqueName !== name);
  const config = await flex.pluginConfigurations.create({
    name: `${name} ${version}`,
    plugins: [
      ...kept.map((p) => ({ plugin_version: p.pluginVersionSid, phase: p.phase })),
      { plugin_version: added.sid, phase: 3 },
    ],
  });
  await flex.pluginReleases.create({ configurationId: config.sid });
  console.log(`Released ${name}@${version}.`);
  console.log(`Kept: ${kept.map((p) => `${p.uniqueName}@${p.version}`).join(', ') || 'nothing'}`);
  if (active)
    console.log(`To undo, release the previous configuration: ${active.configurationSid}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
