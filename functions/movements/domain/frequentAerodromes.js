'use strict';

const { isPlainObject } = require('./normalize');

// The aerodromes a pilot flies to most often, as the app counted them over
// the newest own movements (src/util/frequentAerodromes.ts): the movements'
// `location`, uppercased, without the home aerodrome, most frequent first,
// equal counts alphabetically (localeCompare), at most MAX_FREQUENT. Only
// movements created with exactly the owner's address count. Pure.

const MAX_FREQUENT = 5;

/** Pure. The ICAO codes; [] without an address. */
function frequentAerodromesOf(movements, { email, homeIcao }) {
  if (typeof email !== 'string' || email === '') {
    return [];
  }
  const home = typeof homeIcao === 'string' ? homeIcao.toUpperCase() : null;
  const counts = new Map();
  movements.forEach(movement => {
    if (!isPlainObject(movement) || movement.createdBy !== email) {
      return;
    }
    const { location } = movement;
    if (typeof location !== 'string' || location === '') {
      return;
    }
    const icao = location.toUpperCase();
    if (icao !== home) {
      counts.set(icao, (counts.get(icao) || 0) + 1);
    }
  });
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_FREQUENT)
    .map(([icao]) => icao);
}

module.exports = { frequentAerodromesOf };
