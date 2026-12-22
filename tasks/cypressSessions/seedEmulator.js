'use strict';

// Prepares the database emulator for the session run of Cypress
// (cy:test:sessions, inside `firebase emulators:exec`): loads the database
// rules the app's build makes for projects/cypress-sessions.json, then
// replaces the whole tree by the fixed seed (seed.js). Both as the
// emulator's owner, past the rules.
//
// It writes only to the database emulator of this machine, at
// FIREBASE_DATABASE_EMULATOR_HOST (set by emulators:exec), and only to the
// namespace of the project's firebaseDatabaseUrl; anything else fails
// before a single request.
const projects = require('../../projects');
const { buildRules } = require('../processFirebaseRules');
const { seedData } = require('./seed');

const PROJECT = 'cypress-sessions';
const ENV = 'test';
const LOCAL_HOST = /^(127\.0\.0\.1|localhost):[0-9]{1,5}$/;
const REQUEST_TIMEOUT_MS = 30000;

function fail(message) {
  throw new Error(`seedEmulator: ${message}`);
}

// The emulator and the namespace of the project's database, checked
function target(env = process.env) {
  const host = env.FIREBASE_DATABASE_EMULATOR_HOST;
  if (!host || !LOCAL_HOST.test(host)) {
    fail(`FIREBASE_DATABASE_EMULATOR_HOST must be the database emulator on this machine: ${JSON.stringify(host)}`
      + ' (run inside firebase emulators:exec)');
  }
  const conf = projects.load(PROJECT);
  const environment = (conf.environments || {})[ENV] || {};
  const projectId = environment.firebaseProjectId;
  if (typeof projectId !== 'string' || !projectId.startsWith('demo-')) {
    fail(`projects/${PROJECT}.json must name a demo-* project: ${JSON.stringify(projectId)}`);
  }
  let url;
  try {
    url = new URL(environment.firebaseDatabaseUrl);
  } catch (e) {
    fail(`projects/${PROJECT}.json has no valid firebaseDatabaseUrl`);
  }
  const namespace = url.searchParams.get('ns');
  if (url.host !== host || namespace !== `${projectId}-default-rtdb`) {
    fail(`firebaseDatabaseUrl of projects/${PROJECT}.json (${url.href}) is not the emulator at ${host}`
      + ` with the namespace ${projectId}-default-rtdb`);
  }
  return { host, namespace, conf };
}

async function put(host, namespace, path, body, what) {
  const response = await fetch(`http://${host}/${path}?ns=${encodeURIComponent(namespace)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status !== 200) {
    fail(`${what} failed: ${response.status} ${(await response.text()).slice(0, 300)}`);
  }
}

async function main() {
  const { host, namespace, conf } = target();
  await put(host, namespace, '.settings/rules.json', buildRules(conf, { env: ENV, project: PROJECT }),
    'loading the rules');
  await put(host, namespace, '.json', seedData(), 'writing the seed');
  console.log(`Seeded the database emulator ${host} (${namespace}) for ${PROJECT}`);
}

if (require.main === module) {
  main().catch(e => {
    console.error(e.message);
    process.exitCode = 1;
  });
}

module.exports = { target, main };
