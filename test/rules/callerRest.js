'use strict';

// A client of the database emulator's REST API that reads and writes as a
// caller (auth_variable_override of authOverride.js's `auth`), for the
// emulator probes of test/rules that ask what the rules let a client do:
// e.g. that a client cannot read /movementAssociations or write
// /card-payments, and, in movementApiWriteParity.rules.js, the rules'
// verdict on a movement write as the caller. Until PR I3b-3 the movement
// API itself wrote as the caller this way
// (functions/movements/adapters/databaseRest.js); since then it writes with
// the Admin SDK and only these probes ask the rules.
//
// Only Node's own modules: the root jest run (test:app) loads it without
// the functions' packages.

const EMULATOR_TOKEN = 'owner';
const REQUEST_TIMEOUT_MS = 60000;

// The rules denied the request for the caller.
class RulesRejectedError extends Error {
  constructor(path, operation = 'write') {
    super(`Database rules rejected the ${operation} of ${path}`);
    this.name = 'RulesRejectedError';
    this.path = path;
  }
}

function assertAuthOverride(authOverride) {
  const isValid = authOverride !== null
    && typeof authOverride === 'object'
    && typeof authOverride.uid === 'string'
    && authOverride.uid !== '';
  if (!isValid) {
    // Without a caller the request would run as the emulator's owner.
    throw new TypeError('A request on behalf of a caller needs an auth override with a uid');
  }
}

const isPermissionDenied = (status, body) => status === 401
  && body !== null && typeof body === 'object'
  && typeof body.error === 'string' && /permission denied/i.test(body.error);

async function readJson(response) {
  const text = await response.text();
  try {
    return text === '' ? null : JSON.parse(text);
  } catch (e) {
    return null;
  }
}

/**
 * namespace: the emulator database (?ns=); host: the emulator
 * (FIREBASE_DATABASE_EMULATOR_HOST). Returns {read(path, query,
 * authOverride), write(method, path, body, authOverride)}: read GETs
 * `path` with a query (orderBy, startAt, endAt, limitToFirst; values sent
 * JSON-encoded) and resolves with the value; write sends POST (push),
 * PATCH (update) or PUT (set) and resolves with the answer ({name} for a
 * POST). Both reject with RulesRejectedError when the rules deny the
 * request and with an Error for any other failure.
 */
function createCallerRestClient({
  namespace,
  host = process.env.FIREBASE_DATABASE_EMULATOR_HOST,
  fetchImpl = (...args) => fetch(...args),
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  if (typeof namespace !== 'string' || namespace === '') {
    throw new TypeError('A caller REST client needs the namespace');
  }
  const urlOf = (path, params) => {
    if (!host) {
      throw new Error('FIREBASE_DATABASE_EMULATOR_HOST is not set; run via firebase emulators:exec');
    }
    const segments = path.split('/').map(encodeURIComponent).join('/');
    const query = new URLSearchParams({ ...params, ns: namespace });
    return `http://${host}/${segments}.json?${query}`;
  };

  async function send(method, path, params, body, operation) {
    const response = await fetchImpl(urlOf(path, params), {
      method,
      headers: { Authorization: `Bearer ${EMULATOR_TOKEN}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const answer = await readJson(response);
    if (response.ok) {
      return answer;
    }
    if (isPermissionDenied(response.status, answer)) {
      throw new RulesRejectedError(path, operation);
    }
    throw new Error(`Database ${method} ${path} answered ${response.status}`);
  }

  return {
    async read(path, query, authOverride) {
      assertAuthOverride(authOverride);
      const params = { auth_variable_override: JSON.stringify(authOverride) };
      Object.entries(query || {}).forEach(([name, value]) => {
        params[name] = JSON.stringify(value);
      });
      return send('GET', path, params, undefined, 'read');
    },
    async write(method, path, body, authOverride) {
      assertAuthOverride(authOverride);
      return send(method, path, { auth_variable_override: JSON.stringify(authOverride) }, body, 'write');
    },
  };
}

module.exports = { createCallerRestClient, RulesRejectedError };
