/** @jest-environment node */
'use strict';

const { emailKey, emailOfKey } = require('./emailKey');

// What a key of the Realtime Database must not contain
const INVALID_KEY_CHARS = /[.#$[\]/]/;

describe('functions', () => {
  describe('settings/domain/emailKey', () => {
    it('replaces the characters keys must not contain by their percent codes', () => {
      expect(emailKey('max.muster@flugplatz.ch')).toBe('max%2Emuster@flugplatz%2Ech');
      expect(emailKey("a#b$c/d@x.ch")).toBe('a%23b%24c%2Fd@x%2Ech');
      expect(emailKey('a[b]@x.ch')).toBe('a%5Bb%5D@x%2Ech');
    });

    it('replaces % first, so two addresses never share a key', () => {
      expect(emailKey('a%2E@x.ch')).toBe('a%252E@x%2Ech');
      expect(emailKey('a%2E@x.ch')).not.toBe(emailKey('a.@x.ch'));
    });

    it('keeps the other characters of an address', () => {
      expect(emailKey("pilot+app_1-2!&'*=?^`{|}~@x-y.ch")).toBe("pilot+app_1-2!&'*=?^`{|}~@x-y%2Ech");
    });

    it.each([
      'max.muster@flugplatz.ch',
      'a%2E@x.ch',
      'a%25@x.ch',
      "a#b$c/d.e[f]g%h@sub.x.ch",
      'pilot+app@x.ch',
    ])('gives keys without invalid characters, and the address back: %s', email => {
      const key = emailKey(email);
      expect(INVALID_KEY_CHARS.test(key)).toBe(false);
      expect(emailOfKey(key)).toBe(email);
    });
  });
});
