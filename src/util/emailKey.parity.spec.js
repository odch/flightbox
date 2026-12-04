// Parity: the app reads the entry of the login's address in
// /settings/readAccess under the key the functions write it with
// (functions/settings/domain/emailKey.js against src/util/emailKey.ts).
const functionsKey = require('../../functions/settings/domain/emailKey');
const { emailKey } = require('./emailKey');

const ADDRESSES = [
  'pilot@example.com',
  'max.muster@flugplatz.ch',
  'flugleiter+we@lspl.ch',
  'a/b@x.ch',
  "o'brien#1$@x.ch",
  '50%off@x.ch',
  'a%2Eb@x.ch',
  '[weird]@x.ch',
  '...@x.ch',
];

describe('util', () => {
  describe('emailKey (parity with the functions)', () => {
    it.each(ADDRESSES)('builds the key of %s as the functions do', email => {
      expect(emailKey(email)).toBe(functionsKey.emailKey(email));
    });

    it('builds keys that decode to the address and hold no forbidden character', () => {
      ADDRESSES.forEach(email => {
        expect(functionsKey.emailOfKey(emailKey(email))).toBe(email);
        expect(emailKey(email)).not.toMatch(/[.#$[\]/]/);
      });
    });

    it('replaces the same characters as the functions', () => {
      const special = functionsKey.EMAIL_KEY_REPLACEMENTS.map(([from]) => from).join('');
      expect(emailKey(special)).toBe(functionsKey.emailKey(special));
      expect(emailKey(special)).toBe('%25%2E%23%24%5B%5D%2F');
    });
  });
});
