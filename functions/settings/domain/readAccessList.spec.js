/** @jest-environment node */
'use strict';

const { MAX_READ_ACCESS_ENTRIES, readAccessEmailOf, emailsFromStore } = require('./readAccessList');

const invalid = { validationErrors: [{ field: 'email', reason: 'invalid' }] };

describe('functions', () => {
  describe('settings/domain/readAccessList', () => {
    it('has room for a team', () => {
      expect(MAX_READ_ACCESS_ENTRIES).toBe(100);
    });

    describe('readAccessEmailOf', () => {
      it('takes the address as the sign-in does: trimmed, lower-cased', () => {
        expect(readAccessEmailOf('  Max.Muster@Flugplatz.CH ')).toEqual({ email: 'max.muster@flugplatz.ch' });
        expect(readAccessEmailOf('flugleiter+we@lspl.ch')).toEqual({ email: 'flugleiter+we@lspl.ch' });
      });

      it.each([
        ['nothing', undefined],
        ['no string', 42],
        ['an empty text', ''],
        ['no @', 'max.muster'],
        ['no domain', 'max@'],
        ['a domain without top-level domain', 'max@flugplatz'],
        ['spaces inside', 'max muster@flugplatz.ch'],
        ['several addresses', 'a@x.ch,b@x.ch'],
        ['a too long address', `${'x'.repeat(250)}@x.ch`],
      ])('refuses %s', (_, value) => {
        expect(readAccessEmailOf(value)).toEqual(invalid);
      });
    });

    describe('emailsFromStore', () => {
      it('gives the addresses of the keys, sorted', () => {
        expect(emailsFromStore({
          'safety%2Eofficer@lszt%2Ech': true,
          'flugleiter@lspl%2Ech': true,
          'a%2Fb@x%2Ech': true,
        })).toEqual(['a/b@x.ch', 'flugleiter@lspl.ch', 'safety.officer@lszt.ch']);
      });

      it('is empty without a list', () => {
        expect(emailsFromStore(null)).toEqual([]);
        expect(emailsFromStore(undefined)).toEqual([]);
        expect(emailsFromStore('x')).toEqual([]);
      });

      it('leaves out entries the rules never match', () => {
        expect(emailsFromStore({
          'flugleiter@lspl%2Ech': true,
          // Not true
          'a@x%2Ech': 'true',
          'b@x%2Ech': false,
          // Not the key of a normalized address
          'Max@x%2Ech': true,
          'no-address': true,
          'c%2e@x%2Ech': true,
        })).toEqual(['flugleiter@lspl.ch']);
      });
    });
  });
});
