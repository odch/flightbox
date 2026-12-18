/** @jest-environment node */
'use strict';

// Flag-off guarantee: functions/index.js exports the movement detection
// functions only when the generated config enables the feature. The other
// modules of index.js are replaced by stubs (loading the real Firebase
// SDKs is not possible under jest); projectConfig stays real unless a test
// sets the features.

const fs = require('fs');
const path = require('path');

const DETECTION_EXPORTS = [
  'movementDetectionsOnDepartureWrite',
  'movementDetectionsOnArrivalWrite',
  'scheduledCleanupMovementDetections',
];

// Bump the change marker the movement list polls; exported for every
// tenant.
const CHANGE_MARKER_EXPORTS = [
  'movementChangesOnDepartureWrite',
  'movementChangesOnArrivalWrite',
  'movementChangesOnAssociationWrite',
];

const LOCAL_MODULES = [...new Set(
  [...fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8').matchAll(/require\('(\.\/[^']+)'\)/g)]
    .map(match => match[1])
    .filter(name => name !== './projectConfig' && !name.includes('.generated')),
)];

const stub = name => new Proxy({}, {
  get: (target, prop) => (prop === '__esModule' ? false : `${name}#${String(prop)}`),
});

function loadIndex(features) {
  let loaded;
  jest.isolateModules(() => {
    jest.doMock('firebase-admin/app', () => ({ initializeApp: jest.fn() }));
    LOCAL_MODULES.forEach(name => jest.doMock(name, () => stub(name)));
    // index.js calls this at load time to decide on the PPR cleanup.
    jest.doMock('./ppr/enabled', () => ({ isPprEnabled: () => false }));
    if (features) {
      jest.doMock('./projectConfig', () => ({ readDeployedFeatures: () => features }));
    } else {
      // The real reader on a generated file that does not exist.
      jest.doMock('./projectConfig', () => {
        const actual = jest.requireActual('./projectConfig');
        return {
          ...actual,
          readDeployedFeatures: () => actual.readDeployedFeatures({ file: path.join(__dirname, 'no-such-config.generated.json') }),
        };
      });
    }
    loaded = require('./index');
  });
  return loaded;
}

describe('functions', () => {
  describe('index', () => {
    it('stubs the modules index.js requires', () => {
      expect(LOCAL_MODULES).toEqual(expect.arrayContaining(['./api', './movementDetections/triggers', './movementDetections/cleanup']));
    });

    it('exports no movement detection function without a generated config', () => {
      const exported = Object.keys(loadIndex());
      expect(exported).toContain('api');
      expect(exported.filter(name => /movementdetection/i.test(name))).toEqual([]);
    });

    it('exports no movement detection function when the flag is off', () => {
      const exported = Object.keys(loadIndex({ movementDetectionEnabled: false }));
      DETECTION_EXPORTS.forEach(name => expect(exported).not.toContain(name));
    });

    it('requires the change marker triggers of the movement list', () => {
      expect(LOCAL_MODULES).toContain('./movements/triggers/movementChanges');
    });

    it.each([
      ['without a generated config', undefined],
      ['with the detection flag off', { movementDetectionEnabled: false }],
      ['with the detection flag on', { movementDetectionEnabled: true }],
    ])('exports the change marker triggers %s', (name, features) => {
      const exported = loadIndex(features);
      CHANGE_MARKER_EXPORTS.forEach(exportName => {
        expect(exported[exportName]).toBe(`./movements/triggers/movementChanges#${exportName}`);
      });
    });

    it('exports exactly the triggers and the cleanup when the flag is on', () => {
      const withFlag = loadIndex({ movementDetectionEnabled: true });
      const without = Object.keys(loadIndex({ movementDetectionEnabled: false }));
      expect(Object.keys(withFlag).filter(name => !without.includes(name)).sort()).toEqual([...DETECTION_EXPORTS].sort());
      expect(withFlag.movementDetectionsOnDepartureWrite).toBe('./movementDetections/triggers#movementDetectionsOnDepartureWrite');
      expect(withFlag.movementDetectionsOnArrivalWrite).toBe('./movementDetections/triggers#movementDetectionsOnArrivalWrite');
      expect(withFlag.scheduledCleanupMovementDetections).toBe('./movementDetections/cleanup#scheduledCleanupMovementDetections');
    });
  });
});
