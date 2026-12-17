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
