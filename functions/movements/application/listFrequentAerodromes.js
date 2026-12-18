'use strict';

const { isSharedSession } = require('../domain/decideDelete');
const { LIST_LIMITS } = require('../domain/listQuery');
const { isListOwner, isVerifiedOwner } = require('../domain/listScope');
const { isListable, isOwnListable } = require('../domain/listWindow');
const { frequentAerodromesOf } = require('../domain/frequentAerodromes');

// Use case: the aerodromes the caller flies to most often (GET
// /app/movements/frequent-aerodromes), counted over the newest
// FREQUENT_FETCH own departures and arrivals, as the app counted them
// (domain/frequentAerodromes.js). The owner is the caller's own address
// only; where logins are personal only a verified one (an unverified
// address may be another pilot's, see domain/listScope.js). Port listStore.newest (application/listMovementWindow.js), its
// rows alone: a statistic, no paging. The home aerodrome is policy.icao.

const TYPES = Object.freeze(['departure', 'arrival']);

async function listFrequentAerodromes({ listStore, policy, limits = LIST_LIMITS }, { actor }) {
  if (isSharedSession(actor)) {
    return { ok: false, code: 'permission-denied', reason: 'shared-session' };
  }
  const ownsMovements = policy.personalAccess ? isVerifiedOwner(actor) : isListOwner(actor.email);
  if (!ownsMovements) {
    return { ok: true, aerodromes: [] };
  }
  const owner = actor.email;
  const answers = await Promise.all(TYPES.map(type => listStore.newest(type, {
    owner, beforeMs: null, limit: limits.FREQUENT_FETCH,
  })));
  const movements = answers
    .flatMap(answer => answer.rows)
    .filter(([key, movement]) => isListable(key, movement) && isOwnListable(movement, owner))
    .map(([, movement]) => movement);
  const aerodromes = frequentAerodromesOf(movements, { email: owner, homeIcao: policy.icao });
  return { ok: true, aerodromes: aerodromes.slice(0, limits.MAX_FREQUENT) };
}

module.exports = { listFrequentAerodromes };
