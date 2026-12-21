// Where the app finds the Cloud Functions: the build constant
// __FUNCTIONS_ORIGIN__ (webpack.config.js, buildFunctionsOrigin of
// tasks/generateServerConfig.js). By default it is
// https://europe-west1-<firebaseProjectId>.cloudfunctions.net, for every
// deployed project byte for byte as before; only an emulator-only demo-*
// project may set another one, the functions emulator on this machine
// (the session run of Cypress, projects/cypress-sessions.json).
//
// The constants are read when a URL is built: the specs set them per
// test. Without __FUNCTIONS_ORIGIN__ (specs; webpack always defines it)
// the default of __FIREBASE_PROJECT_ID__ applies; without either the URL
// is never built.

const FUNCTIONS_REGION = 'europe-west1';

const buildOrigin = (): string | undefined =>
  typeof __FUNCTIONS_ORIGIN__ === 'string' && __FUNCTIONS_ORIGIN__ !== ''
    ? __FUNCTIONS_ORIGIN__
    : undefined;

const projectId = (): string | undefined =>
  typeof __FIREBASE_PROJECT_ID__ === 'string' && __FIREBASE_PROJECT_ID__ !== ''
    ? __FIREBASE_PROJECT_ID__
    : undefined;

/** The origin of the Cloud Functions, without a trailing slash. */
export function functionsOrigin(): string {
  const origin = buildOrigin();
  if (origin) {
    return origin;
  }
  const project = projectId();
  if (!project) {
    throw new Error('The functions origin is unknown: neither __FUNCTIONS_ORIGIN__ nor the project is set');
  }
  return `https://${FUNCTIONS_REGION}-${project}.cloudfunctions.net`;
}

/**
 * The URL of a function, or of a path of one, e.g. functionsUrl('auth') or
 * functionsUrl('api/app/movements/departures'). A leading slash is taken
 * the same way; the query of the path stays.
 */
export function functionsUrl(path: string): string {
  const relative = String(path).replace(/^\/+/, '');
  if (relative === '') {
    throw new Error('functionsUrl needs the path of a function');
  }
  return `${functionsOrigin()}/${relative}`;
}
