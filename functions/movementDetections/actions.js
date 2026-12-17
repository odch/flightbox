'use strict';

// POST /v1/movement-detections/<date>/actions: operator actions of the
// "Abgleich" (admins only). Detections are addressed by their stable ids;
// every action ends with a server-side recompute of the day.

const { isoUtcToLocal, isStoredDateTime } = require('../reports/airstat/zurichTime');
const { recomputeDay } = require('./recompute');
const {
  MOVEMENT_TYPES, CLOSE_RESOLUTIONS, REASONS_BY_RESOLUTION, MAX_NOTE_LENGTH,
  isPlainObject, isValidDate, normalizeRegistration, addressKey, movementRefKey, compact,
} = require('./model');

const ACTIONS = ['contact', 'close', 'reopen', 'link', 'recorded', 'unlink'];
const BODY_KEYS = ['action', 'detectionIds', 'note', 'resolution', 'reason', 'movement'];
const DETECTION_ID_RE = /^[a-z]+_[a-z]+_[0-9a-f]{6}_[TLG]_\d+(_\d+)?$/;
const MOVEMENT_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_IDS = 200;

class ActionError extends Error {
  constructor(status, error, message, field) {
    super(message);
    this.status = status;
    this.error = error;
    this.field = field;
  }
}

const invalid = (field, message) => new ActionError(400, 'invalid_request', message, field);
const conflict = (error, message) => new ActionError(409, error, message);

function parseActionRequest(params, body) {
  const date = params && params.date;
  if (!isValidDate(date)) {
    throw invalid('date', 'date must be a calendar date YYYY-MM-DD');
  }
  if (!isPlainObject(body)) {
    throw invalid('body', 'body must be a JSON object');
  }
  Object.keys(body).forEach(key => {
    if (!BODY_KEYS.includes(key)) {
      throw invalid(key, `Unknown field ${key}`);
    }
  });
  const { action, detectionIds, resolution, reason, movement } = body;
  if (!ACTIONS.includes(action)) {
    throw invalid('action', `action must be one of ${ACTIONS.join(', ')}`);
  }
  if (!Array.isArray(detectionIds) || detectionIds.length < 1 || detectionIds.length > MAX_IDS
    || !detectionIds.every(id => typeof id === 'string' && DETECTION_ID_RE.test(id))) {
    throw invalid('detectionIds', `detectionIds must be a list of 1 to ${MAX_IDS} detection ids`);
  }

  let note;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string' || body.note.length > MAX_NOTE_LENGTH) {
      throw invalid('note', `note must be a string of at most ${MAX_NOTE_LENGTH} characters`);
    }
    note = body.note.trim() || undefined;
  }

  const request = { date, action, detectionIds: [...new Set(detectionIds)], note };

  if (action === 'close') {
    if (!CLOSE_RESOLUTIONS.includes(resolution)) {
      throw invalid('resolution', `resolution must be one of ${CLOSE_RESOLUTIONS.join(', ')}`);
    }
    if (!REASONS_BY_RESOLUTION[resolution].includes(reason)) {
      throw invalid('reason', `reason must be one of ${REASONS_BY_RESOLUTION[resolution].join(', ')}`);
    }
    if (reason === 'other' && !note) {
      throw invalid('note', 'note is required for reason other');
    }
    request.resolution = resolution;
    request.reason = reason;
  } else {
    if (resolution !== undefined) {
      throw invalid('resolution', 'resolution is only allowed for close');
    }
    if (reason !== undefined) {
      throw invalid('reason', 'reason is only allowed for close');
    }
  }

  const needsMovement = action === 'link' || action === 'recorded';
  if (movement !== undefined && movement !== null) {
    if (!needsMovement && action !== 'unlink') {
      throw invalid('movement', `movement is not allowed for ${action}`);
    }
    if (!isPlainObject(movement) || Object.keys(movement).some(key => key !== 'type' && key !== 'key')
      || !MOVEMENT_TYPES.includes(movement.type)
      || typeof movement.key !== 'string' || !MOVEMENT_KEY_RE.test(movement.key)) {
      throw invalid('movement', 'movement must be {type: departure|arrival, key}');
    }
    request.movement = { type: movement.type, key: movement.key };
  } else if (needsMovement) {
    throw invalid('movement', `movement is required for ${action}`);
  }
  return request;
}

// Keeps the end of an appended note when it grows beyond the limit.
const limitNote = note => (note && note.length > MAX_NOTE_LENGTH ? note.slice(note.length - MAX_NOTE_LENGTH) : note);

/**
 * Pure. The review writes of one detection, as paths relative to its
 * `review` node: every field of the new state (cleared ones as null), the
 * audit fields and a new history entry `<now>_<n>`.
 */
function applyReview(previous, { action, status, resolution, reason, note, user, now }) {
  const prev = isPlainObject(previous) ? previous : {};
  const storedNote = action === 'contact' && prev.status === 'in_clarification' && prev.note
    ? limitNote([prev.note, note].filter(Boolean).join('\n'))
    : note;
  const history = isPlainObject(prev.history) ? prev.history : {};
  const n = Object.keys(history).filter(key => key.startsWith(`${now}_`)).length;
  return {
    status,
    resolution: resolution || null,
    reason: reason || null,
    note: storedNote || null,
    updatedAt: now,
    updatedBy: user,
    [`history/${now}_${n}`]: compact({ action, status, resolution, reason, note, at: now, by: user }),
  };
}

const rowHasMovement = (row, movement) => Boolean(movement) && (
  (isPlainObject(row.movement) && row.movement.type === movement.type && row.movement.key === movement.key)
  || (isPlainObject(row.movements) && isPlainObject(row.movements[movementRefKey(movement.type, movement.key)])));

const kindAllows = (kind, type) => kind === 'touch_and_go'
  || (kind === 'takeoff' && type === 'departure')
  || (kind === 'landing' && type === 'arrival');

// A detection that a review or link may be written to: present, not
// superseded and still a complete detection (source and time).
const isLiveDetection = d => isPlainObject(d) && d.superseded !== true
  && typeof d.source === 'string' && isStoredDateTime(d.time);

// Writes `value` at the '/'-separated `path` below `target` (null deletes).
function writeAtPath(target, path, value) {
  const keys = path.split('/');
  let node = target;
  keys.slice(0, -1).forEach(key => {
    if (!isPlainObject(node[key])) {
      node[key] = {};
    }
    node = node[key];
  });
  const last = keys[keys.length - 1];
  if (value === null) {
    delete node[last];
  } else {
    node[last] = value;
  }
}

// An address memory entry without the entry it replaced (one level only).
const memoryEntry = memory => compact({
  registration: memory.registration,
  by: memory.by,
  at: memory.at,
  detectionId: memory.detectionId,
});

/**
 * Applies a parsed request: {date, request, user, now, projectConfig}.
 * Throws ActionError (400 / 409). Returns {summary, detectionIds}.
 */
async function applyAction(db, { date, request, user, now, projectConfig }) {
  const dayPath = `/movementDetections/days/${date}`;
  const detections = (await db.ref(`${dayPath}/detections`).once('value')).val() || {};
  const match = (await db.ref(`${dayPath}/match`).once('value')).val() || {};
  const groups = isPlainObject(match.groups) ? match.groups : {};
  const rows = isPlainObject(match.rows) ? match.rows : {};

  // 1. Expand the ids over the cross-source groups.
  const expanded = [];
  const add = id => {
    if (!expanded.includes(id)) expanded.push(id);
  };
  const groupKind = new Map();
  Object.values(groups).forEach(group => {
    if (isPlainObject(group) && isPlainObject(group.detectionIds)) {
      Object.keys(group.detectionIds).forEach(id => groupKind.set(id, group.kind));
    }
  });
  request.detectionIds.forEach(id => {
    add(id);
    Object.values(groups).forEach(group => {
      if (isPlainObject(group) && isPlainObject(group.detectionIds) && group.detectionIds[id]) {
        Object.keys(group.detectionIds).forEach(add);
      }
    });
  });
  const ids = expanded.filter(id => isLiveDetection(detections[id]));
  if (ids.length === 0) {
    throw conflict('detections_changed', 'The detections changed, reload the day');
  }
  const candidates = Object.keys(rows).sort()
    .filter(rowId => isPlainObject(rows[rowId]) && isPlainObject(rows[rowId].detectionIds) && rows[rowId].detectionIds[ids[0]]);
  if (candidates.length === 0) {
    throw conflict('detections_changed', 'The detections changed, reload the day');
  }
  const rowId = candidates.find(id => rowHasMovement(rows[id], request.movement)) || candidates[0];
  const row = rows[rowId];
  const status = row.status;

  const { action, note } = request;
  // Per detection: the writes relative to its node, computed from its
  // current value inside the transaction below.
  let detectionWrites = null;
  const memoryUpdates = {};
  const reviewWrites = change => (d, writes) => {
    const fields = applyReview(d.review, { action, note, user, now, ...change });
    Object.entries(fields).forEach(([key, value]) => {
      writes[`review/${key}`] = value;
    });
  };
  const invalidTransition = () => conflict('invalid_transition', `${action} is not possible for a row in status ${status}`);

  if (action === 'contact') {
    if (status !== 'open' && status !== 'in_clarification') throw invalidTransition();
    detectionWrites = reviewWrites({ status: 'in_clarification' });
  } else if (action === 'close') {
    if (status !== 'open' && status !== 'in_clarification') throw invalidTransition();
    detectionWrites = reviewWrites({ status: 'done', resolution: request.resolution, reason: request.reason });
    // "Wrong aircraft" for a detection whose registration comes only from
    // the address memory: the memory is wrong, forget it.
    if (request.reason === 'wrong_aircraft' && row.towPlane !== true && !ids.some(id => detections[id].registration)) {
      const seen = new Set();
      for (const id of ids) {
        const d = detections[id];
        const key = addressKey(d.addressType, d.address);
        if (seen.has(key)) continue;
        seen.add(key);
        const memory = (await db.ref(`/movementDetections/aircraftAddresses/${key}`).once('value')).val();
        if (isPlainObject(memory)) {
          memoryUpdates[`aircraftAddresses/${key}`] = null;
        }
      }
    }
  } else if (action === 'reopen') {
    if (status !== 'done' && status !== 'in_clarification') throw invalidTransition();
    detectionWrites = reviewWrites({ status: 'open' });
  } else if (action === 'link' || action === 'recorded') {
    const { movement } = request;
    const fromReview = status === 'open' || status === 'in_clarification' || status === 'done';
    const towPlane = row.towPlane === true;
    if (!towPlane && !fromReview && !(status === 'matched' && rowHasMovement(row, movement))) throw invalidTransition();
    const stored = (await db.ref(`/${movement.type}s/${movement.key}`).once('value')).val();
    if (!isPlainObject(stored) || stored.anonymized === true) {
      throw invalid('movement', 'movement not found');
    }
    if (!isStoredDateTime(stored.dateTime) || isoUtcToLocal(stored.dateTime).date !== date) {
      throw invalid('movement', `movement is not on ${date}`);
    }
    const registration = normalizeRegistration(stored.immatriculation);
    if (towPlane) {
      // Tow plane rows compare all movements of the registration with the
      // detections of the day by landing count; a link to single groups
      // would break that. Every movement of the registration is counted
      // by the recompute, so there is nothing to write.
      if (!registration || registration !== row.registration) {
        throw invalid('movement', `a tow plane row can only be resolved with a movement of ${row.registration}`);
      }
    } else {
      // The group kind decides: a touch-and-go seen by both sources groups
      // an OGN landing and an OGN takeoff, and fits either type.
      const kindOf = id => groupKind.get(id) || detections[id].kind;
      const incompatible = ids.find(id => !kindAllows(kindOf(id), movement.type));
      if (incompatible) {
        throw invalid('movement', `a ${kindOf(incompatible)} cannot be linked to a ${movement.type}`);
      }
      const refKey = movementRefKey(movement.type, movement.key);
      const writeReview = reviewWrites({ status: 'done', resolution: action === 'recorded' ? 'recorded' : 'linked' });
      detectionWrites = (d, writes) => {
        writes.link = { type: movement.type, key: movement.key, by: user, at: now };
        writes[`unlinked/${refKey}`] = null;
        writeReview(d, writes);
      };

      // Remember the registration of an address without one (FLARM gliders,
      // unknown ICAO addresses); an explicit link corrects a different one.
      // No admin e-mail in this long-lived node.
      if (registration) {
        const seen = new Set();
        for (const id of ids) {
          const d = detections[id];
          const key = addressKey(d.addressType, d.address);
          if (d.registration || seen.has(key)) continue;
          seen.add(key);
          const memory = (await db.ref(`/movementDetections/aircraftAddresses/${key}`).once('value')).val();
          if (!isPlainObject(memory) || normalizeRegistration(memory.registration) !== registration) {
            // Keep the entry it replaces: unlinking this link restores it.
            const previous = isPlainObject(memory) && normalizeRegistration(memory.registration)
              ? memoryEntry(memory) : undefined;
            memoryUpdates[`aircraftAddresses/${key}`] = compact({
              registration, by: { uid: user.uid }, at: now, detectionId: id, previous,
            });
          }
        }
      }
    }
  } else if (action === 'unlink') {
    if (row.kind !== 'matched') throw invalidTransition();
    if (row.towPlane === true) {
      throw invalid('movement', 'unlink is not available for tow plane rows');
    }
    const movement = request.movement || (isPlainObject(row.movement) ? { type: row.movement.type, key: row.movement.key } : null);
    if (!movement) {
      throw invalid('movement', 'movement is required for this row');
    }
    const refKey = movementRefKey(movement.type, movement.key);
    const writeReview = reviewWrites({ status: 'open' });
    detectionWrites = (d, writes) => {
      writes[`unlinked/${refKey}`] = { by: user, at: now };
      if (isPlainObject(d.link) && d.link.type === movement.type && d.link.key === movement.key) {
        writes.link = null;
      }
      writeReview(d, writes);
    };

    // Undo an address registration that this link wrote (a wrong manual
    // link would otherwise stick to the address for the retention): restore
    // the entry it replaced, else forget it. A memory learned by another
    // link is kept, even with the same registration: the other detections
    // of the address still rely on it (close with wrong_aircraft forgets it).
    const storedMovement = (await db.ref(`/${movement.type}s/${movement.key}`).once('value')).val();
    const movementRegistration = normalizeRegistration(
      (isPlainObject(storedMovement) && storedMovement.immatriculation)
      || (rowHasMovement(row, movement) && isPlainObject(row.movement) && row.movement.immatriculation));
    const seen = new Set();
    for (const id of ids) {
      const d = detections[id];
      const key = addressKey(d.addressType, d.address);
      if (d.registration || seen.has(key)) continue;
      seen.add(key);
      const memory = (await db.ref(`/movementDetections/aircraftAddresses/${key}`).once('value')).val();
      if (isPlainObject(memory) && ids.includes(memory.detectionId)
        && (!movementRegistration || normalizeRegistration(memory.registration) === movementRegistration)) {
        const previous = isPlainObject(memory.previous) && normalizeRegistration(memory.previous.registration)
          ? memoryEntry(memory.previous) : null;
        memoryUpdates[`aircraftAddresses/${key}`] = previous;
      }
    }
  }

  if (detectionWrites) {
    // In a transaction: an ingest may have removed or renamed a detection
    // since it was read; a plain update would then recreate a partial node.
    let changed = false;
    await db.ref(`${dayPath}/detections`).transaction(current => {
      changed = !isPlainObject(current) || ids.some(id => !isLiveDetection(current[id]));
      if (changed) {
        return current;
      }
      const next = { ...current };
      ids.forEach(id => {
        const writes = {};
        detectionWrites(current[id], writes);
        const node = JSON.parse(JSON.stringify(current[id]));
        Object.entries(compact(writes)).forEach(([path, value]) => writeAtPath(node, path, value));
        next[id] = node;
      });
      return compact(next);
    });
    if (changed) {
      throw conflict('detections_changed', 'The detections changed, reload the day');
    }
  }
  if (Object.keys(memoryUpdates).length > 0) {
    await db.ref('/movementDetections').update(memoryUpdates);
  }
  const result = await recomputeDay(db, date, projectConfig, { now });
  return { summary: result ? result.summary : undefined, detectionIds: ids };
}

module.exports = { ActionError, parseActionRequest, applyReview, applyAction, ACTIONS };
