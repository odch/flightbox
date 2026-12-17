'use strict';

const { passkeysOf } = require('./passkeys');

// As verifyRegistration.js stores a credential
const STORED = {
  publicKey: 'cHVia2V5',
  counter: 7,
  transports: ['internal', 'hybrid'],
  aaguid: 'aa-guid',
  backupEligible: true,
  backupState: false,
  deviceName: 'Chrome on macOS',
  createdAt: 1765000000000,
  lastUsedAt: 1765100000000,
};

describe('functions', () => {
  describe('account/domain/passkeys', () => {
    it.each([[null], [undefined], ['x'], [42], [true]])('answers %p as no passkeys', stored => {
      expect(passkeysOf(stored)).toEqual([]);
    });

    it('answers an empty node as no passkeys', () => {
      expect(passkeysOf({})).toEqual([]);
    });

    it('gives only the four public fields of a credential', () => {
      expect(passkeysOf({ Y3JlZDE: STORED })).toEqual([
        { credentialId: 'Y3JlZDE', deviceName: 'Chrome on macOS', createdAt: 1765000000000, lastUsedAt: 1765100000000 },
      ]);
      const [passkey] = passkeysOf({ Y3JlZDE: STORED });
      expect(Object.keys(passkey).sort()).toEqual(['createdAt', 'credentialId', 'deviceName', 'lastUsedAt']);
    });

    it('answers missing or odd values as null', () => {
      expect(
        passkeysOf({
          a: { publicKey: 'x' },
          b: { deviceName: 42, createdAt: '1765000000000', lastUsedAt: NaN },
          c: { deviceName: '', createdAt: Infinity, lastUsedAt: null },
          d: { deviceName: ['Phone'], createdAt: true, lastUsedAt: { at: 1 } },
        }),
      ).toEqual([
        { credentialId: 'a', deviceName: null, createdAt: null, lastUsedAt: null },
        { credentialId: 'b', deviceName: null, createdAt: null, lastUsedAt: null },
        { credentialId: 'c', deviceName: '', createdAt: null, lastUsedAt: null },
        { credentialId: 'd', deviceName: null, createdAt: null, lastUsedAt: null },
      ]);
    });

    it('skips children that are no objects', () => {
      expect(passkeysOf({ a: true, b: 'x', c: 1, d: null, e: { deviceName: 'Phone', createdAt: 1 } })).toEqual([
        { credentialId: 'e', deviceName: 'Phone', createdAt: 1, lastUsedAt: null },
      ]);
    });

    it('keeps the order of the stored keys', () => {
      expect(
        passkeysOf({ AAA: { createdAt: 3 }, BBB: { createdAt: 1 }, CCC: { createdAt: 2 } }).map(p => p.credentialId),
      ).toEqual(['AAA', 'BBB', 'CCC']);
    });
  });
});
