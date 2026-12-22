'use strict';

// REST access to the database emulator as its owner, past the rules: the
// emulator runs of test/rules seed and change the data the Admin SDK
// adapters under test read and write (movementApiWriteCases.rules.js,
// movementApiReadCases.rules.js, syncWrite.js). No module of its own
// beyond Node's (the root jest run, test:app, has no
// functions/node_modules).

function emulatorHost() {
  const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
  if (!host) {
    throw new Error('FIREBASE_DATABASE_EMULATOR_HOST is not set; run via firebase emulators:exec');
  }
  return host;
}

function urlFor(namespace, path) {
  const query = new URLSearchParams({ ns: namespace });
  const segments = path.split('/').map(encodeURIComponent).join('/');
  return `http://${emulatorHost()}/${segments}.json?${query}`;
}

// How long a request may wait for the emulator. A request it never answers
// (seen once in CI, after a run of 503 answers) fails with that message
// instead of after undici's five minutes.
const REQUEST_TIMEOUT_MS = 60000;

/**
 * fetch() with a deadline for the answer and its body; resolves with the
 * status and the body text. `what` names the request in the error.
 */
async function emulatorFetch(url, options, what, timeoutMs = REQUEST_TIMEOUT_MS) {
  try {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
    return { status: response.status, text: await response.text() };
  } catch (e) {
    if (e && e.name === 'TimeoutError') {
      throw new Error(`${what}: no answer from the emulator within ${timeoutMs / 1000} s`);
    }
    throw e;
  }
}

/**
 * One REST request as the emulator's owner (past the rules). Resolves when
 * the database took it, rejects otherwise.
 */
async function request(namespace, method, path, body, { timeoutMs } = {}) {
  const { status, text } = await emulatorFetch(urlFor(namespace, path), {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, `${method} ${path} in ${namespace}`, timeoutMs);
  if (status !== 200) {
    throw new Error(`${method} ${path} in ${namespace} failed: ${status} ${text.slice(0, 300)}`);
  }
}

const RULES_ATTEMPTS = 8;

// Answers to a rules PUT that say the namespace is not ready yet, not
// that the rules are wrong.
const RULES_NOT_READY = new Set([
  404, // a new namespace, while many are created at once
  503, // "Firebase database instance is inactive", also on a reload
]);

// 0.2, 0.4, 0.8, 1.6, 3.2, then 5 s: about 16 s in all.
const rulesPause = attempt => Math.min(200 * 2 ** (attempt - 1), 5000);

function reportRetry(namespace, status, attempt) {
  process.stderr.write(`Loading rules into ${namespace}: ${status}, attempt ${attempt} of ${RULES_ATTEMPTS}\n`);
}

/**
 * Loads rules into a namespace. While a run uses many namespaces at once,
 * the emulator now and then answers a rules PUT with 404 (the first PUT of
 * a new namespace) or 503 (instance inactive, also on a later reload);
 * such a PUT is tried again, with growing pauses, at most RULES_ATTEMPTS
 * times in all, each retry reported on stderr. Any other answer, and no
 * answer within the timeout, fails at once.
 */
async function loadRules(namespace, rulesObject, { pause = rulesPause, onRetry = reportRetry, timeoutMs } = {}) {
  for (let attempt = 1; ; attempt++) {
    const { status, text } = await emulatorFetch(`http://${emulatorHost()}/.settings/rules.json?ns=${namespace}`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer owner' },
      body: JSON.stringify(rulesObject),
    }, `Loading rules into ${namespace}`, timeoutMs);
    if (status === 200) {
      return;
    }
    if (!RULES_NOT_READY.has(status) || attempt >= RULES_ATTEMPTS) {
      throw new Error(`Loading rules into ${namespace} failed: ${status} ${text}`);
    }
    onRetry(namespace, status, attempt);
    await new Promise(resolve => setTimeout(resolve, pause(attempt)));
  }
}

// The /settings a case needs (lock and customs base URL), or null.
function settingsOf(testCase) {
  const settings = {};
  const { lockDate, lockDateIso } = testCase.settings || {};
  if (lockDate !== undefined) {
    settings.lockDate = lockDate;
  }
  if (lockDateIso !== undefined) {
    settings.lockDateIso = lockDateIso;
  }
  if (testCase.customsBaseUrl !== undefined) {
    settings.customsDeclarationApp = { baseUrl: testCase.customsBaseUrl };
  }
  return Object.keys(settings).length > 0 ? settings : null;
}

/**
 * The namespaces of a run's lanes, `<prefix>-0` ... `<prefix>-<count - 1>`.
 * Every variant reuses them (reset() loads its rules and replaces the
 * data), so a run creates `count` namespaces in all, not one set per
 * variant: the emulator keeps every namespace it ever served.
 */
function laneNamespaces(prefix, count) {
  return Array.from({ length: count }, (_, lane) => `${prefix}-${lane}`);
}

/** Runs `worker(item)` for every item with at most `limit` at a time. */
async function inPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async (_, lane) => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], lane);
    }
  });
  await Promise.all(lanes);
  return results;
}

module.exports = {
  inPool, laneNamespaces, request, loadRules, rulesPause, settingsOf,
};
