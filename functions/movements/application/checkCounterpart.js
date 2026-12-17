'use strict';

const { counterpartWindowErrors, isCounterpart } = require('../domain/counterpart');

// Use case: whether this instance holds a counterpart of a pilot's
// movement elsewhere (GET /app/movements/counterpart), for the pilot app,
// which pairs a departure at A with the arrival at B from the pilot's own
// movements and cannot see one recorded by staff or under another login.
// Any creator counts, so the movements are read with the server's rights;
// the caller learns only yes or no. The HTTP layer admits only access
// tokens of the central login with movements:read; their only client is
// the pilot app's server, which asks only with the values of a movement
// Flightbox listed as the pilot's own.
//
// Repository port (adapters/rtdbMovementRepository.js):
//   loadMovementsOfPeriod(type, {fromMs, toMs})
//                             -> [[key, movement]], dateTime in the period,
//                                read with the server's rights
// Limiter port (adapters/rtdbCounterpartLimiter.js):
//   acquire(subject)          -> whether a check is left in the window
//   retryAfterMs(subject)     -> ms until the window ends

const reject = (code, details) => ({ ok: false, code, ...details });

/**
 * criteria: {type: 'departure' | 'arrival', immatriculation, location
 * (normalised, see domain/counterpart.js registrationOf and icaoCodeOf),
 * fromMs, toMs}; actor: the caller (actor.uid is counted against the
 * limit). Resolves with {ok: true, found} or {ok: false, code, ...}:
 * 'invalid-argument' with validationErrors (window rules, checked first, no
 * check counted), 'resource-exhausted' with reason 'rate-limited' and
 * retryAfterMs (nothing read).
 */
async function checkCounterpart({ repository, limiter, actor, criteria, now = Date.now }) {
  const { type, fromMs, toMs } = criteria;
  const errors = counterpartWindowErrors({ fromMs, toMs, nowMs: now() });
  if (errors.length > 0) {
    return reject('invalid-argument', { validationErrors: errors });
  }
  if (!(await limiter.acquire(actor.uid))) {
    return reject('resource-exhausted', { reason: 'rate-limited', retryAfterMs: await limiter.retryAfterMs(actor.uid) });
  }
  const entries = await repository.loadMovementsOfPeriod(type, { fromMs, toMs });
  return { ok: true, found: entries.some(([, movement]) => isCounterpart(movement, criteria)) };
}

module.exports = { checkCounterpart };
