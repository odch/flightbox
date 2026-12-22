'use strict';

const fs = require('fs');
const path = require('path');

// Since PR I3b-3 the movement API writes /departures and /arrivals with the
// Admin SDK (as the server) instead of as the caller. The functions that
// run on those writes must not depend on who wrote: none of them may read
// the writer (event.auth, authType, authId of the v2 database events). This
// lists every trigger on the movement nodes, so a new one is looked at too.

const ROOT = path.join(__dirname, '..', '..');

// The sources that define a database trigger on a movement node.
const MOVEMENT_TRIGGER = /ref:\s*['"`]\/(departures|arrivals)\/|bumpOn\(\s*['"`]\/(departures|arrivals)\//;

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : sources(file);
    }
    return entry.name.endsWith('.js') && !entry.name.endsWith('.spec.js') ? [file] : [];
  });
}

const triggerFiles = sources(ROOT)
  .filter(file => MOVEMENT_TRIGGER.test(fs.readFileSync(file, 'utf8')))
  .map(file => path.relative(ROOT, file))
  .sort();

describe('functions', () => {
  describe('triggers on the movement nodes', () => {
    it('are the known ones', () => {
      expect(triggerFiles).toEqual([
        'associatedMovements/setAssociatedMovementsTriggers.js',
        'enrichMovements.js',
        'fees/computeArrivalFees.js',
        'movementDetections/triggers.js',
        'movements/triggers/movementChanges.js',
      ]);
    });

    it.each(triggerFiles)('%s does not depend on who wrote the movement', file => {
      const source = fs.readFileSync(path.join(ROOT, file), 'utf8');

      expect(source).not.toMatch(/\.auth\b|\bauthType\b|\bauthId\b|\bauthContext\b/);
    });
  });
});
