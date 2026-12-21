/** @jest-environment node */
'use strict';

// FA4 export guard: functions/index.js chooses its exports by the auth
// mode, decided once when it loads (readDeployedFeatures().firebaseAuth,
// see projectConfig.authMode.spec.js):
//  - Firebase (default): exactly today's exports;
//  - firebaseAuth: false: without the e-mail code and passkey functions
//    (they sign in with Firebase Authentication), with the scheduled
//    cleanupExpiredSessions instead. Nothing exported then may reach
//    Firebase Authentication: an Auth whose every use throws and is
//    recorded (poisonedAuth) stays untouched while every export runs.
//
// Here the export lists, with the local modules stubbed (as
// index.spec.js); index.sessionModeGuard.spec.js runs the real modules.

const fs = require('fs');
const path = require('path');

// Today's exports (with no feature of the generated config on)
const FIREBASE_EXPORTS = Object.freeze([
  'auth',
  'generateSignInCode',
  'verifySignInCode',
  'cleanupExpiredSignInCodes',
  'generateWebauthnRegistrationOptions',
  'verifyWebauthnRegistration',
  'generateWebauthnAuthenticationOptions',
  'verifyWebauthnAuthentication',
  'removeWebauthnCredential',
  'cleanupExpiredWebauthnChallenges',
  'revokeKioskSessionsOnTokenRotation',
  'revokeGuestSessionsOnTokenRotation',
  'api',
  'webhook',
  'setAssociatedMovementOnCreatedDeparture',
  'setAssociatedMovementOnCreatedArrival',
  'setAssociatedMovementOnUpdatedDeparture',
  'setAssociatedMovementOnUpdatedArrival',
  'movementChangesOnDepartureWrite',
  'movementChangesOnArrivalWrite',
  'movementChangesOnAssociationWrite',
  'scheduledAerodromesUpdate',
  'scheduledAircraftListUpdate',
  'setAssociatedMovementOnDeletedDeparture',
  'setAssociatedMovementOnDeletedArrival',
  'updateCustomsInvoiceRecipientsOnUpdate',
  'updateCustomsSelfDeclarationEmailsOnUpdate',
  'updateCustomsHomebasedAircraftOnUpdate',
  'enrichDepartureOnCreate',
  'enrichDepartureOnUpdate',
  'enrichArrivalOnCreate',
  'enrichArrivalOnUpdate',
  'updateArrivalPaymentStatusOnCardPaymentUpdate',
  'computeArrivalFeesOnWrite',
  'deriveLockDateIsoOnWrite',
]);

// Firebase Authentication only: the e-mail code and the passkeys
const FIREBASE_ONLY = Object.freeze([
  'generateSignInCode',
  'verifySignInCode',
  'cleanupExpiredSignInCodes',
  'generateWebauthnRegistrationOptions',
  'verifyWebauthnRegistration',
  'generateWebauthnAuthenticationOptions',
  'verifyWebauthnAuthentication',
  'removeWebauthnCredential',
  'cleanupExpiredWebauthnChallenges',
]);

const SESSION_EXPORTS = Object.freeze([
  ...FIREBASE_EXPORTS.filter(name => !FIREBASE_ONLY.includes(name)),
  'cleanupExpiredSessions',
]);

const sorted = names => [...names].sort();

describe('functions', () => {
  describe('index by auth mode (FA4)', () => {
    describe('the export lists (local modules stubbed)', () => {
      const localModules = () => [...new Set(
        [...fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8').matchAll(/require\('(\.\/[^']+)'\)/g)]
          .map(match => match[1])
          .filter(name => name !== './projectConfig' && !name.includes('.generated')),
      )];

      const stub = name => new Proxy({}, {
        get: (target, prop) => (prop === '__esModule' ? false : `${name}#${String(prop)}`),
      });

      // firebaseAuth: the switch as the generated config has it
      // (undefined: absent); testFunctions: test-config.generated.js
      function loadIndex({ firebaseAuth, testFunctions = false }) {
        const features = { movementDetectionEnabled: false, ...(firebaseAuth === undefined ? {} : { firebaseAuth }) };
        const config = { firebaseProjectId: 'lspl-test', ...(firebaseAuth === undefined ? {} : { firebaseAuth }) };
        let loaded;
        jest.isolateModules(() => {
          jest.doMock('firebase-admin/app', () => ({ initializeApp: jest.fn() }));
          localModules().forEach(name => jest.doMock(name, () => stub(name)));
          jest.doMock('./ppr/enabled', () => ({ isPprEnabled: () => false }));
          jest.doMock('./projectConfig', () => ({
            readDeployedFeatures: () => features,
            loadProjectConfig: () => config,
            runtimeProjectId: () => 'lspl-test',
          }));
          // doMock outlives isolateModules: set it on every load
          jest.doMock('./test-config.generated.js', () => testFunctions, { virtual: true });
          loaded = require('./index');
        });
        return loaded;
      }

      it.each([
        ['absent', undefined],
        ['true', true],
      ])('exports exactly today\'s functions with firebaseAuth %s', (label, firebaseAuth) => {
        expect(Object.keys(loadIndex({ firebaseAuth }))).toEqual([...FIREBASE_EXPORTS]);
      });

      it('exports exactly the session mode\'s functions with firebaseAuth: false', () => {
        expect(sorted(Object.keys(loadIndex({ firebaseAuth: false })))).toEqual(sorted(SESSION_EXPORTS));
      });

      it.each([
        ['absent', undefined],
        ['false', false],
      ])('exports createTestEmailToken with the test config, firebaseAuth %s', (label, firebaseAuth) => {
        const exported = Object.keys(loadIndex({ firebaseAuth, testFunctions: true }));
        expect(exported).toContain('createTestEmailToken');
        expect(Object.keys(loadIndex({ firebaseAuth }))).not.toContain('createTestEmailToken');
      });
    });
  });
});
