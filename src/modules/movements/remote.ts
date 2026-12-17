import firebase, {getIdToken} from '../../util/firebase';
import {
  get, child, query, orderByChild, startAt, limitToFirst,
  endAt as fbEndAt, onValue, update, push
} from 'firebase/database';
import {appApiRequest, AppApiError} from '../../util/appApi';
import {toOrderKey} from './pagination'
import {saveMovementViaApi} from './remoteApi'

const associationListeners = new Map<string, () => void>();

// High code point used as the inclusive upper bound of a createdBy prefix.
const PREFIX_END = '\uf8ff'

export function loadLimited(path: string, start: any, limit: number | null | undefined, endAt: any, createdBy?: string) {
  if (createdBy) {
    // Non-admin reads are bounded to the caller's own createdBy_orderKey prefix
    // so the query satisfies the read rules and cannot return other pilots'
    // rows. Both bounds are aligned to the orderKey format via toOrderKey.
    const startAtParam = typeof start === 'number' ? toOrderKey(createdBy, start) : `${createdBy}_`
    const endAtParam = endAt ? toOrderKey(createdBy, endAt) : `${createdBy}_${PREFIX_END}`
    const boundedQuery = query(
      firebase(path),
      orderByChild('createdBy_orderKey'),
      startAt(startAtParam),
      fbEndAt(endAtParam)
    );
    const limitedQuery = limit ? query(boundedQuery, limitToFirst(limit)) : boundedQuery;
    return get(limitedQuery).then(snapshot => ({snapshot, ref: limitedQuery}));
  }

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

export function addMovementAssociationListener(movementType: string, movementKey: string, callback: (snapshot: any) => void) {
  const dbRef = child(
    child(firebase('/movementAssociations'), movementType === 'departure' ? 'departures' : 'arrivals'),
    movementKey
  );
  const unsubscribe = onValue(dbRef, callback);
  associationListeners.set(`${movementType}:${movementKey}`, unsubscribe);
}

export function removeMovementAssociationListener(movementType: string, movementKey: string) {
  const key = `${movementType}:${movementKey}`;
  associationListeners.get(key)?.();
  associationListeners.delete(key);
}

export function removeAllAssociationListeners() {
  associationListeners.forEach(unsubscribe => unsubscribe());
  associationListeners.clear();
}
