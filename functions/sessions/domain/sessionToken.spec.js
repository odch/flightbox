'use strict';

const {
  TOKEN_BYTES,
  TOKEN_LENGTH,
  tokenOf,
  isWellFormedToken,
  sessionKeyOf,
  isSessionKey,
  grantOf,
  isGrant,
} = require('./sessionToken');

// The session token: 32 bytes of a CSPRNG (the randomBytes port of the
// use cases), base64url without padding. Only its SHA-256 (hex) is stored,
// as the key /sessions/<hash>.

const COUNTING = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const COUNTING_TOKEN = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const COUNTING_KEY = 'ea866a757e4c38babfa8127cbe9a409d3e1f93a00ff1488ff735fcf917afffd0';

describe('functions', () => {
  describe('sessions/domain/sessionToken', () => {
    it('takes 32 bytes, 43 characters of base64url', () => {
      expect(TOKEN_BYTES).toBe(32);
      expect(TOKEN_LENGTH).toBe(43);
    });

    describe('tokenOf', () => {
      it('writes the bytes as base64url without padding', () => {
        expect(tokenOf(COUNTING)).toBe(COUNTING_TOKEN);
        expect(tokenOf(Buffer.alloc(32, 0xff))).toBe(`${'_'.repeat(42)}8`);
        expect(tokenOf(Buffer.alloc(32, 0xfb))).toMatch(/^[A-Za-z0-9_-]{43}$/);
      });

      it('takes a Uint8Array as well', () => {
        expect(tokenOf(new Uint8Array(COUNTING))).toBe(COUNTING_TOKEN);
      });

      it.each([
        ['31 bytes', Buffer.alloc(31, 1)],
        ['33 bytes', Buffer.alloc(33, 1)],
        ['no bytes', Buffer.alloc(0)],
        ['a string', 'a'.repeat(32)],
        ['null', null],
        ['undefined', undefined],
        ['an array of numbers', Array.from({ length: 32 }, () => 1)],
      ])('refuses %s', (name, bytes) => {
        expect(() => tokenOf(bytes)).toThrow();
      });
    });

    describe('isWellFormedToken', () => {
      it.each([
        ['the token of counting bytes', COUNTING_TOKEN],
        ['all dashes and underscores', `${'-_'.repeat(21)}A`],
        ['digits', '0'.repeat(43)],
      ])('accepts %s', (name, token) => {
        expect(isWellFormedToken(token)).toBe(true);
      });

      it.each([
        ['42 characters', COUNTING_TOKEN.slice(1)],
        ['44 characters', `${COUNTING_TOKEN}A`],
        ['with padding', `${COUNTING_TOKEN}=`],
        ['the padded base64 length', `${COUNTING_TOKEN.slice(0, 42)}=`],
        ['base64 + and /', `${'+/'.repeat(21)}A`],
        ['a space', `${COUNTING_TOKEN.slice(0, 42)} `],
        ['leading whitespace', ` ${COUNTING_TOKEN.slice(1)}`],
        ['a line break', `${COUNTING_TOKEN.slice(0, 42)}\n`],
        ['a dot', `${COUNTING_TOKEN.slice(0, 42)}.`],
        ['a non-ASCII letter', `${COUNTING_TOKEN.slice(0, 42)}é`],
        ['the empty string', ''],
        ['a stored key (64 hex)', COUNTING_KEY],
        ['a number', 42],
        ['null', null],
        ['undefined', undefined],
        ['an object', { token: COUNTING_TOKEN }],
        ['an array', [COUNTING_TOKEN]],
        ['a String object', new String(COUNTING_TOKEN)], // eslint-disable-line no-new-wrappers
      ])('refuses %s', (name, token) => {
        expect(isWellFormedToken(token)).toBe(false);
      });

      it('accepts every token tokenOf writes', () => {
        for (let fill = 0; fill < 256; fill += 17) {
          expect(isWellFormedToken(tokenOf(Buffer.alloc(32, fill)))).toBe(true);
        }
      });
    });

    describe('sessionKeyOf', () => {
      it('is the SHA-256 of the token, in lower-case hex', () => {
        expect(sessionKeyOf(COUNTING_TOKEN)).toBe(COUNTING_KEY);
      });

      it('differs for tokens that differ in one character only', () => {
        const other = `${COUNTING_TOKEN.slice(0, 42)}g`;
        expect(sessionKeyOf(other)).not.toBe(COUNTING_KEY);
        expect(isSessionKey(sessionKeyOf(other))).toBe(true);
      });

      it('refuses a malformed token instead of hashing it', () => {
        expect(() => sessionKeyOf(`${COUNTING_TOKEN}=`)).toThrow();
        expect(() => sessionKeyOf('')).toThrow();
        expect(() => sessionKeyOf(null)).toThrow();
      });

      it('does not contain the token', () => {
        expect(sessionKeyOf(COUNTING_TOKEN)).not.toContain(COUNTING_TOKEN);
      });
    });

    describe('isSessionKey', () => {
      it('accepts 64 lower-case hex characters', () => {
        expect(isSessionKey(COUNTING_KEY)).toBe(true);
        expect(isSessionKey('0'.repeat(64))).toBe(true);
      });

      it.each([
        ['upper-case hex', COUNTING_KEY.toUpperCase()],
        ['63 characters', COUNTING_KEY.slice(1)],
        ['65 characters', `${COUNTING_KEY}0`],
        ['a non-hex letter', `${COUNTING_KEY.slice(0, 63)}g`],
        ['a path', `../${COUNTING_KEY.slice(3)}`],
        ['a slash inside', `${COUNTING_KEY.slice(0, 32)}/${COUNTING_KEY.slice(33)}`],
        ['a token', COUNTING_TOKEN],
        ['the empty string', ''],
        ['a number', 1],
        ['null', null],
        ['undefined', undefined],
      ])('refuses %s', (name, key) => {
        expect(isSessionKey(key)).toBe(false);
      });
    });

    describe('grantOf', () => {
      it('gives 64 lower-case hex characters, the same for the same access token', () => {
        expect(grantOf('guest-access-token')).toMatch(/^[0-9a-f]{64}$/);
        expect(grantOf('guest-access-token')).toBe(grantOf('guest-access-token'));
        expect(isGrant(grantOf('guest-access-token'))).toBe(true);
      });

      it('tells access tokens apart and does not contain the token', () => {
        expect(grantOf('guest-access-token')).not.toBe(grantOf('guest-access-token-2'));
        expect(grantOf('guest-access-token')).not.toContain('guest-access-token');
      });

      it('is not the plain SHA-256 of the access token', () => {
        const plain = require('crypto').createHash('sha256').update('guest-access-token').digest('hex');
        expect(grantOf('guest-access-token')).not.toBe(plain);
      });

      it.each([
        ['the empty string', ''],
        ['a number', 42],
        ['null', null],
        ['undefined', undefined],
      ])('throws for %s, without naming it', (name, value) => {
        expect(() => grantOf(value)).toThrow('not an access token');
      });
    });
  });
});
