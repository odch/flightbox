import firebase, {getIdToken} from '../../util/firebase';
import {
  get, child, query, orderByChild, startAt, limitToFirst,
  endAt as fbEndAt, update, push
} from 'firebase/database';
import {appApiRequest, AppApiError} from '../../util/appApi';
import {firebaseToLocal} from '../../util/movements'
import {saveMovementViaApi} from './remoteApi'

// Only the movement detections still read the movements straight from the
// database; the movement list goes through the app API (loadMovementList).
export function loadLimited(path: string, start: any, limit: number | null | undefined, endAt: any) {
  const baseQuery = query(
    firebase(path),
    orderByChild('negativeTimestamp'),
    startAt(start)
  );
  const limitedQuery = limit
    ? query(baseQuery, limitToFirst(limit))
    : query(baseQuery, fbEndAt(endAt));

  return get(limitedQuery).then(snapshot => ({snapshot, ref: limitedQuery}));
}

// One movement by its key and its delete go through the app API on every
// project (GET and DELETE app/movements/<type>/<key>, server side
// functions/movements/http/movementRoutes.js registerMovementItemRoutes).

const API_TYPES: Record<string, string> = {departure: 'departures', arrival: 'arrivals'};

// The characters of push keys, as the API checks them. Anything else is no
// movement the app created, and is never put into a request path.
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;

// What the API adds that the app keeps elsewhere (key, type) or not at all.
const NOT_STORED = ['type', 'key', 'homeBase', 'landingFeePayable', 'associatedMovement'];

function movementPath(movementType: string, key: string) {
  const type = Object.prototype.hasOwnProperty.call(API_TYPES, movementType) ? API_TYPES[movementType] : null;
  if (!type) {
    throw new Error(`Unknown movement type ${movementType}`);
  }
  return `app/movements/${type}/${encodeURIComponent(key)}`;
}

// Only the API's own answer for "none, or not yours" (404 with reason
// not-found, functions/movements/http/movementRoutes.js). Any other 404, e.g.
// Express's HTML 404 of functions deployed without these routes (an older
// deploy, a rollback), is an error: the movement may well exist.
export const isMovementNotFound = (e: unknown) =>
  e instanceof AppApiError && e.status === 404 && e.reason === 'not-found';

// One movement as the database stores it (dateTime, no key/type), or null when
// there is none the user may read (the API answers 404 not-found for both).
// Rejects on any other failure.
export async function loadMovementByKey(movementType: string, key: string): Promise<Record<string, any> | null> {
  const path = movementPath(movementType, key);
  if (!MOVEMENT_KEY.test(key)) {
    return null;
  }
  try {
    const {movement} = await appApiRequest('GET', path, await getIdToken());
    if (!movement || typeof movement !== 'object' || Array.isArray(movement)) {
      throw new Error('Malformed movement answer');
    }
    // The full view never carries `own`; the minimised view of an older
    // functions deploy does (and lacks others' personal data). Saving a form
    // filled from it would wipe those fields, so it is refused.
    if (Object.prototype.hasOwnProperty.call(movement, 'own')) {
      throw new Error('Movement answer of an older API');
    }
    const stored = {...movement};
    NOT_STORED.forEach(field => delete stored[field]);
    return stored;
  } catch (e) {
    if (isMovementNotFound(e)) {
      return null;
    }
    throw e;
  }
}

// Deletes one movement. Rejects with the AppApiError (status, reason) when
// the API refuses, e.g. 409 movement-locked or 404 not-found.
export async function deleteMovementByKey(movementType: string, key: string): Promise<void> {
  const path = movementPath(movementType, key);
  if (!MOVEMENT_KEY.test(key)) {
    throw new Error('Invalid movement key');
  }
  await appApiRequest('DELETE', path, await getIdToken());
}

// Per-aerodrome flag (projects/<name>.json, see projects/Configuration.md).
// __CONF__ is not defined in unit tests unless a spec sets it.
export function movementWritesViaApi(): boolean {
  return typeof __CONF__ !== 'undefined' && __CONF__ !== null && __CONF__.movementWritesViaApi === true;
}

export function saveMovement(path: string, key: string | null | undefined, movement: Record<string, unknown>): Promise<string> {
  if (movementWritesViaApi()) {
    return saveMovementViaApi(path, key, movement);
  }
  return new Promise(async (resolve, reject) => {
    try {
      if (key) {
        await update(child(firebase(path), key), movement);
        resolve(key);
      } else {
        const newRef = await push(firebase(path), movement);
        resolve(newRef.key as string);
      }
    } catch (error) {
      reject(error);
    }
  });
}

// The movement list goes through the app API on every project (GET
// app/movements/list, server side functions/movements/http/
// movementListRoutes.js): pages of the newest movements before a cursor, or
// a span of times (both inclusive, ms since the epoch).
export type MovementListQuery = {limit: number, before?: number} | {from: number, to?: number};

export type AssociationView = {type: string, key?: string} | null;

export interface MovementListAnswer {
  version: number;
  movements: Record<string, any>[];
  associatedMovements: {
    departures: Record<string, AssociationView>;
    arrivals: Record<string, AssociationView>;
  };
  next: number | null;
  truncated: boolean;
}

const MALFORMED_LIST = 'Malformed movement list answer';

// The polling loop waits for each request: one that hangs (a stalled
// connection, a cold start behind a proxy) is aborted after these many ms,
// so the next tick, a wake or a refresh after an own write is not held up.
const LIST_TIMEOUT_MS = 30000;
const VERSION_TIMEOUT_MS = 10000;

const isPlainObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOwn = (value: object, field: string) => Object.prototype.hasOwnProperty.call(value, field);

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isMovementType = (value: unknown): value is string =>
  typeof value === 'string' && hasOwn(API_TYPES, value);

const isMovementKey = (value: unknown): value is string =>
  typeof value === 'string' && MOVEMENT_KEY.test(value);

// null (nothing stored yet), {type: 'none'}, a partner type alone (one the
// user may not read) or a partner type with its key.
function isAssociationView(value: unknown): boolean {
  if (value === null) {
    return true;
  }
  if (!isPlainObject(value)) {
    return false;
  }
  if (value.type === 'none') {
    return true;
  }
  if (!isMovementType(value.type)) {
    return false;
  }
  return !hasOwn(value, 'key') || isMovementKey(value.key);
}

function isListRow(value: unknown): value is Record<string, any> {
  return isPlainObject(value)
    && isMovementType(value.type)
    && isMovementKey(value.key)
    && typeof value.dateTime === 'string'
    && hasOwn(value, 'associatedMovement')
    && isAssociationView(value.associatedMovement);
}

function queryString(query: MovementListQuery): string {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([name, value]) => {
    if (value !== undefined) {
      params.append(name, String(value));
    }
  });
  return params.toString();
}

// The rows newest first in the local form (date and time instead of
// dateTime, key and type set), their associations by type and key. Rejects
// with an Error naming no value for a malformed answer, and passes the
// API's refusal (AppApiError with status and reason) on as it is.
export async function loadMovementList(query: MovementListQuery): Promise<MovementListAnswer> {
  const answer = await appApiRequest(
    'GET', `app/movements/list?${queryString(query)}`, await getIdToken(), undefined, {timeoutMs: LIST_TIMEOUT_MS}
  );
  if (!isPlainObject(answer)
    || !isCount(answer.version)
    || !Array.isArray(answer.movements)
    || !(answer.next === null || isCount(answer.next))
    || typeof answer.truncated !== 'boolean'
    || !answer.movements.every(isListRow)) {
    throw new Error(MALFORMED_LIST);
  }
  const associatedMovements: MovementListAnswer['associatedMovements'] = {departures: {}, arrivals: {}};
  const movements = answer.movements.map((row: Record<string, any>) => {
    const stored = {...row};
    NOT_STORED.forEach(field => delete stored[field]);
    const movement = firebaseToLocal(stored as any);
    movement.key = row.key;
    movement.type = row.type;
    associatedMovements[API_TYPES[row.type] as 'departures' | 'arrivals'][row.key] = row.associatedMovement;
    return movement;
  });
  return {
    version: answer.version,
    movements,
    associatedMovements,
    next: answer.next,
    truncated: answer.truncated,
  };
}

// The change marker of the movements (GET app/movements/version): it rises
// with every write of a movement or an association.
export async function loadMovementsVersion(): Promise<number> {
  const answer = await appApiRequest(
    'GET', 'app/movements/version', await getIdToken(), undefined, {timeoutMs: VERSION_TIMEOUT_MS}
  );
  if (!isPlainObject(answer) || !isCount(answer.version)) {
    throw new Error('Malformed movement version answer');
  }
  return answer.version;
}
