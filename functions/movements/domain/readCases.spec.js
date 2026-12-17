'use strict';

const { VARIANT_NAMES, loadVariant } = require('./testing/projectPolicies');
const { buildReadCases, factsFor, ACTORS, READ_ACCESS_SEED } = require('./testing/readCases');
const { emailKey } = require('../../settings/domain/emailKey');
const { mayReadInFull } = require('./fullView');
const { readAccess } = require('./readAccess');

// The read cases of the table shared with the emulator parity run
// (test/rules/movementReadDeleteParity.rules.js); the delete cases run in
// decideDelete.spec.js.
describe('movement domain', () => {
  describe.each(VARIANT_NAMES)('read and delete cases for %s', variantName => {
    const { policy } = loadVariant(variantName);
    const cases = buildReadCases(policy);
    const reads = cases.filter(testCase => testCase.op === 'read');

    it('has unique case names', () => {
      expect(new Set(cases.map(testCase => testCase.name)).size).toBe(cases.length);
    });

    it('has reads and deletes of both types, deletes always of a stored movement', () => {
      ['read', 'delete'].forEach(op => ['departure', 'arrival'].forEach(type =>
        expect(cases.filter(testCase => testCase.op === op && testCase.type === type).length).toBeGreaterThan(10)));
      cases.filter(testCase => testCase.op === 'delete').forEach(testCase =>
        expect([testCase.name, testCase.existing !== null && typeof testCase.existing === 'object'])
          .toEqual([testCase.name, true]));
    });

    it('marks only refused deletes as tightenings', () => {
      cases.filter(testCase => testCase.tightening === true).forEach(testCase => {
        expect([testCase.name, testCase.op, testCase.expected.ok]).toEqual([testCase.name, 'delete', false]);
      });
    });

    it.each(reads.map(testCase => [testCase.name, testCase]))('%s', (name, testCase) => {
      const { actor, existing, expected } = testCase;
      const reader = readAccess(actor, policy, factsFor(actor));

      expect(mayReadInFull(actor, reader, existing)).toBe(expected);
    });
  });

  describe('the seeds of the table', () => {
    it('lists the verified and the unverified reader, nobody else', () => {
      expect(READ_ACCESS_SEED).toEqual({
        'reader@example%2Ecom': true,
        'unverified@example%2Ecom': true,
      });
      expect(emailKey('reader@example.com')).toBe('reader@example%2Ecom');
    });

    it('gives the facts the repository would load', () => {
      expect(factsFor(ACTORS.admin)).toEqual({ appUid: 'admin-uid', admin: true, onReadAccessList: false });
      expect(factsFor(ACTORS.staleAdmin)).toEqual({ appUid: 'stale-admin-uid', admin: false, onReadAccessList: false });
      expect(factsFor(ACTORS.reader)).toEqual({ appUid: 'reader-uid', admin: false, onReadAccessList: true });
      expect(factsFor(ACTORS.unverifiedReader)).toEqual({ appUid: 'unverified-uid', admin: false, onReadAccessList: true });
      expect(factsFor(ACTORS.guest)).toEqual({ appUid: 'guest', admin: false, onReadAccessList: false });
      expect(ACTORS.unverifiedReader.emailVerified).toBe(false);
      expect(ACTORS.guest).toEqual({
        uid: 'guest', email: null, emailVerified: false, isAdmin: false, isGuest: true, isKiosk: false,
      });
    });
  });
});
