// Test helper (FA5): a fake of the functions as a client of session mode
// (firebaseAuth: false) sees them through fetch, after
// functions/sessions/README.md and projects/Configuration.md:
//
// - the sign-ins answer {sessionToken, expiresAt, absoluteExpiresAt, kind}
//   and no `token`: the `auth` function (guest_token, kiosk_token) and the
//   api function's central sign-in (POST /auth/central, /auth/central/token);
// - GET /users/me/session answers {session, identity} for a live session
//   (functions/account, FA5), 401 for any other bearer;
// - POST /auth/session/sign-out ends the bearer's session: 204;
// - every other route of the api function answers what `routes` says
//   (default 200 {}) for a live session, 401 otherwise.
//
// `outage` makes the api function fail: 'status' answers 503, 'network'
// rejects the fetch. `signOutFailure` does the same for the sign-out alone.
// The tokens are opaque, 43 characters of base64url.

const PROJECT_ID = 'test-project';
const FUNCTIONS = `https://europe-west1-${PROJECT_ID}.cloudfunctions.net`;
const API = `${FUNCTIONS}/api`;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const T0 = Date.parse('2027-01-10T08:00:00.000Z');

const PERSONAL_EMAIL = 'pilot@example.com';
const PERSONAL_UID = 'pilot@example%2Ecom';

const DEFAULT_FLAGS = Object.freeze({
  admin: false,
  readAccess: false,
  links: true,
  hintsDismissable: true,
  movementDetectionVisible: false,
});

// 43 characters of base64url, distinct per name
const tokenOf = name => `${name}_${'Q7xZ0pLk9mN2vB4cR8sT1uW3yA5dF6gH-jK'}`.slice(0, 43).padEnd(43, 'z');

const respond = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: body === undefined
    ? () => Promise.reject(new SyntaxError('Unexpected end of JSON input'))
    : () => Promise.resolve(body),
  text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
});

const UNAUTHENTICATED = { error: { code: 'unauthenticated', message: 'Invalid or expired token' } };
const UNAVAILABLE = { error: { code: 'internal', message: 'Internal error' } };

function headerOf(init, name) {
  const headers = (init && init.headers) || {};
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const found = Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase());
  return found ? headers[found] : null;
}

function bearerOf(init) {
  const value = headerOf(init, 'Authorization');
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice('Bearer '.length) : null;
}

function bodyOf(init) {
  try {
    return init && typeof init.body === 'string' ? JSON.parse(init.body) : null;
  } catch (e) {
    return null;
  }
}

function createFakeSessionApi() {
  const api = {
    // token -> identity of the live sessions
    sessions: new Map(),
    // uid -> overrides of the session flags
    flags: { guest: { links: false }, kiosk: { links: false, hintsDismissable: false } },
    routes: {},
    outage: null,
    signOutFailure: null,
    signOuts: [],
    issued: 0,
  };

  api.identityOf = token => api.sessions.get(token) || null;

  // Issues a session of `kind` as the sign-ins do: their answer
  api.issue = (kind, email = PERSONAL_EMAIL, name = undefined) => {
    api.issued += 1;
    const sessionToken = tokenOf(name || `${kind}${api.issued}`);
    const identity = kind === 'personal'
      ? { uid: email.replace(/\./g, '%2E'), email, emailVerified: true }
      : { uid: kind, email: null, emailVerified: false };
    const answer = {
      sessionToken,
      expiresAt: T0 + 7 * DAY,
      absoluteExpiresAt: T0 + 30 * DAY,
      kind,
    };
    api.sessions.set(sessionToken, {
      ...identity,
      kind,
      expiresAt: answer.expiresAt,
      absoluteExpiresAt: answer.absoluteExpiresAt,
    });
    return answer;
  };

  // The server ends a session (expired, revoked, rotated access token)
  api.revoke = token => {
    api.sessions.delete(token);
  };

  const failure = mode => (mode === 'network'
    ? Promise.reject(new TypeError('Failed to fetch'))
    : Promise.resolve(respond(503, UNAVAILABLE)));

  api.fetch = jest.fn(async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = bodyOf(init);

    if (url === `${FUNCTIONS}/auth` && method === 'POST') {
      if (body && (body.mode === 'guest_token' || body.mode === 'kiosk_token')) {
        return respond(200, api.issue(body.mode === 'guest_token' ? 'guest' : 'kiosk'));
      }
      return respond(400, { error: 'Invalid mode' });
    }
    if (!url.startsWith(`${API}/`)) {
      return respond(404, { error: 'Not found' });
    }
    if (api.outage) {
      return failure(api.outage);
    }
    const route = url.slice(API.length).replace(/^\/api\//, '/');
    if (method === 'POST' && (route === '/auth/central' || route === '/auth/central/token')) {
      return respond(200, api.issue('personal'));
    }
    const bearer = bearerOf(init);
    if (method === 'POST' && route === '/auth/session/sign-out') {
      api.signOuts.push(bearer);
      if (api.signOutFailure) {
        return failure(api.signOutFailure);
      }
      if (bearer) {
        api.sessions.delete(bearer);
      }
      return respond(bearer ? 204 : 401, bearer ? undefined : UNAUTHENTICATED);
    }
    const identity = bearer ? api.identityOf(bearer) : null;
    if (!identity) {
      return respond(401, UNAUTHENTICATED);
    }
    if (method === 'GET' && route === '/users/me/session') {
      return respond(200, {
        session: { ...DEFAULT_FLAGS, ...(api.flags[identity.uid] || {}) },
        identity: { ...identity },
      });
    }
    const handler = api.routes[`${method} ${route}`];
    return handler ? handler(init) : respond(200, {});
  });

  // The calls of fetch to a route of the api function ('/users/me/session')
  api.callsTo = route => api.fetch.mock.calls.filter(([url]) => {
    const path = String(url).startsWith(`${API}/`) ? String(url).slice(API.length).replace(/^\/api\//, '/') : null;
    return path === route;
  });

  return api;
}

module.exports = {
  PROJECT_ID,
  FUNCTIONS,
  API,
  T0,
  PERSONAL_EMAIL,
  PERSONAL_UID,
  DEFAULT_FLAGS,
  createFakeSessionApi,
  respond,
  tokenOf,
  // The Authorization header of a fetch call's init, plain object or Headers
  authorizationOf: init => headerOf(init, 'Authorization'),
};
