'use strict';

const {
  SESSION_KINDS,
  SHARED_KINDS,
  ABSOLUTE_LIFETIME_MS,
  IDLE_LIFETIME_MS,
  TOUCH_INTERVAL_MS,
  MAX_CLOCK_SKEW_MS,
  MAX_SUB_LENGTH,
  REASONS,
  subjectOf,
  newRecord,
  expiresAtOf,
  isExpired,
  needsTouch,
  touchOf,
  sessionViewOf,
  isSharedKind,
  isCurrentGrant,
} = require('./session');
const { grantOf } = require('./sessionToken');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const T0 = Date.parse('2027-01-10T08:00:00.000Z');
const SUB = 'b3c1d0e2-5f6a-4b7c-8d9e-0f1a2b3c4d5e';
const GRANT = grantOf('guest-access-token');
const OTHER_GRANT = grantOf('rotated-access-token');

const personal = (overrides = {}) => ({
  kind: 'personal', email: 'pilot@example.com', sub: SUB,
  createdAt: T0, lastUsedAt: T0, expiresAt: T0 + IDLE_LIFETIME_MS, ...overrides,
});
const guest = (overrides = {}) => ({
  kind: 'guest', grant: GRANT, createdAt: T0, lastUsedAt: T0, expiresAt: T0 + IDLE_LIFETIME_MS, ...overrides,
});

describe('functions', () => {
  describe('sessions/domain/session', () => {
    describe('the constants', () => {
      it('knows the kinds personal, guest and kiosk; guest and kiosk are shared', () => {
        expect(SESSION_KINDS).toEqual({ PERSONAL: 'personal', GUEST: 'guest', KIOSK: 'kiosk' });
        expect([...SHARED_KINDS].sort()).toEqual(['guest', 'kiosk']);
        expect(Object.isFrozen(SESSION_KINDS)).toBe(true);
        expect(Object.isFrozen(SHARED_KINDS)).toBe(true);
      });

      it('lives 30 days at most, 7 days without use, and touches after an hour', () => {
        expect(ABSOLUTE_LIFETIME_MS).toBe(30 * DAY);
        expect(IDLE_LIFETIME_MS).toBe(7 * DAY);
        expect(TOUCH_INTERVAL_MS).toBe(HOUR);
        // the touch interval is a small part of the idle lifetime
        expect(TOUCH_INTERVAL_MS * 24).toBeLessThan(IDLE_LIFETIME_MS);
      });

      it('takes records written up to 5 minutes ahead of the clock', () => {
        expect(MAX_CLOCK_SKEW_MS).toBe(5 * MINUTE);
      });

      it('names the reasons of a refused request', () => {
        expect(REASONS).toEqual({
          UNKNOWN_KIND: 'unknown-kind',
          INVALID_EMAIL: 'invalid-email',
          EMAIL_ON_SHARED: 'email-on-shared-session',
          SUB_ON_SHARED: 'sub-on-shared-session',
          INVALID_SUB: 'invalid-sub',
          NOT_SHARED_KIND: 'not-a-shared-kind',
          INVALID_GRANT: 'invalid-grant',
          GRANT_ON_PERSONAL: 'grant-on-personal-session',
        });
        expect(MAX_SUB_LENGTH).toBe(255);
      });
    });

    describe('subjectOf', () => {
      it('takes a personal session with the normalized e-mail and the sub', () => {
        expect(subjectOf({ kind: 'personal', email: '  Pilot@Example.COM ', sub: SUB }))
          .toEqual({ ok: true, subject: { kind: 'personal', email: 'pilot@example.com', sub: SUB } });
      });

      it('normalizes the e-mail as the sign-in does', () => {
        const { normalizeEmail } = require('../../auth/signInEmail');
        const raw = ' Mixed.Case+Tag@Sub.Example.CH';
        expect(subjectOf({ kind: 'personal', email: raw }).subject.email).toBe(normalizeEmail(raw));
      });

      it('takes a personal session without sub (the sub is for information only)', () => {
        expect(subjectOf({ kind: 'personal', email: 'pilot@example.com' }))
          .toEqual({ ok: true, subject: { kind: 'personal', email: 'pilot@example.com' } });
        expect(subjectOf({ kind: 'personal', email: 'pilot@example.com', sub: null }))
          .toEqual({ ok: true, subject: { kind: 'personal', email: 'pilot@example.com' } });
      });

      it.each(['guest', 'kiosk'])('takes a %s session with a grant, without e-mail and sub', kind => {
        expect(subjectOf({ kind, grant: GRANT })).toEqual({ ok: true, subject: { kind, grant: GRANT } });
        expect(subjectOf({ kind, grant: GRANT, email: null, sub: null }))
          .toEqual({ ok: true, subject: { kind, grant: GRANT } });
      });

      it.each([
        ['no grant', undefined],
        ['null', null],
        ['the access token itself', 'guest-access-token'],
        ['upper-case hex', GRANT.toUpperCase()],
        ['63 characters', GRANT.slice(1)],
        ['a number', 42],
      ])('refuses a shared session with %s as grant (it could outlive a rotation)', (name, grant) => {
        expect(subjectOf({ kind: 'guest', grant })).toEqual({ ok: false, reason: REASONS.INVALID_GRANT });
        expect(subjectOf({ kind: 'kiosk', grant })).toEqual({ ok: false, reason: REASONS.INVALID_GRANT });
      });

      it('refuses a grant on a personal session', () => {
        expect(subjectOf({ kind: 'personal', email: 'pilot@example.com', grant: GRANT }))
          .toEqual({ ok: false, reason: REASONS.GRANT_ON_PERSONAL });
      });

      it('keeps no other field of the request', () => {
        expect(subjectOf({ kind: 'guest', grant: GRANT, admin: true, createdAt: 1 }))
          .toEqual({ ok: true, subject: { kind: 'guest', grant: GRANT } });
        expect(subjectOf({ kind: 'personal', email: 'pilot@example.com', token: 'x', uid: 'u' }))
          .toEqual({ ok: true, subject: { kind: 'personal', email: 'pilot@example.com' } });
      });

      it.each([
        ['an unknown kind', { kind: 'admin' }],
        ['a kind in other letter case', { kind: 'Guest' }],
        ['no kind', { email: 'pilot@example.com' }],
        ['a kind that is not a string', { kind: ['guest'] }],
        ['an inherited name as kind', { kind: 'constructor' }],
        ['null', null],
        ['undefined', undefined],
        ['a string', 'guest'],
        ['an array', ['guest']],
      ])('refuses %s', (name, request) => {
        expect(subjectOf(request)).toEqual({ ok: false, reason: REASONS.UNKNOWN_KIND });
      });

      it.each([
        ['no e-mail', { kind: 'personal' }],
        ['a null e-mail', { kind: 'personal', email: null }],
        ['an empty e-mail', { kind: 'personal', email: '' }],
        ['an address without domain', { kind: 'personal', email: 'pilot@' }],
        ['two addresses', { kind: 'personal', email: 'a@example.com,b@example.com' }],
        ['an address with angle brackets', { kind: 'personal', email: 'Pilot <pilot@example.com>' }],
        ['an e-mail that is not a string', { kind: 'personal', email: { email: 'pilot@example.com' } }],
        ['an address longer than 254', { kind: 'personal', email: `${'a'.repeat(250)}@example.com` }],
      ])('refuses a personal session with %s', (name, request) => {
        expect(subjectOf(request)).toEqual({ ok: false, reason: REASONS.INVALID_EMAIL });
      });

      it.each(['guest', 'kiosk'])('refuses an e-mail on a %s session', kind => {
        expect(subjectOf({ kind, email: 'pilot@example.com' })).toEqual({ ok: false, reason: REASONS.EMAIL_ON_SHARED });
        expect(subjectOf({ kind, email: '' })).toEqual({ ok: false, reason: REASONS.EMAIL_ON_SHARED });
      });

      it.each(['guest', 'kiosk'])('refuses a sub on a %s session', kind => {
        expect(subjectOf({ kind, sub: SUB })).toEqual({ ok: false, reason: REASONS.SUB_ON_SHARED });
        expect(subjectOf({ kind, sub: '' })).toEqual({ ok: false, reason: REASONS.SUB_ON_SHARED });
      });

      it.each([
        ['a number', 42],
        ['an object', { sub: SUB }],
        ['an array', [SUB]],
        ['true', true],
        ['the empty string', ''],
        ['a string of 256 characters', 'a'.repeat(MAX_SUB_LENGTH + 1)],
      ])('refuses a personal session whose sub is %s', (name, sub) => {
        expect(subjectOf({ kind: 'personal', email: 'pilot@example.com', sub }))
          .toEqual({ ok: false, reason: REASONS.INVALID_SUB });
      });

      it('takes a sub of 255 characters', () => {
        const sub = 's'.repeat(MAX_SUB_LENGTH);
        expect(subjectOf({ kind: 'personal', email: 'pilot@example.com', sub }).subject.sub).toBe(sub);
      });
    });

    describe('newRecord', () => {
      it('stores the subject, created and last used now, expiring after the idle lifetime', () => {
        expect(newRecord({ kind: 'personal', email: 'pilot@example.com', sub: SUB }, T0)).toEqual({
          kind: 'personal', email: 'pilot@example.com', sub: SUB,
          createdAt: T0, lastUsedAt: T0, expiresAt: T0 + IDLE_LIFETIME_MS,
        });
      });

      it('stores no e-mail or sub where the subject has none, and the grant of a shared one', () => {
        const record = newRecord({ kind: 'kiosk', grant: GRANT }, T0);
        expect(record).toEqual({
          kind: 'kiosk', grant: GRANT, createdAt: T0, lastUsedAt: T0, expiresAt: T0 + IDLE_LIFETIME_MS,
        });
        expect(Object.keys(record).sort()).toEqual(['createdAt', 'expiresAt', 'grant', 'kind', 'lastUsedAt']);
      });
    });

    describe('expiresAtOf', () => {
      it('is the idle end while it comes before the absolute end', () => {
        expect(expiresAtOf({ createdAt: T0, lastUsedAt: T0 })).toBe(T0 + 7 * DAY);
        expect(expiresAtOf({ createdAt: T0, lastUsedAt: T0 + 10 * DAY })).toBe(T0 + 17 * DAY);
        expect(expiresAtOf({ createdAt: T0, lastUsedAt: T0 + 23 * DAY - 1 })).toBe(T0 + 30 * DAY - 1);
      });

      it('is the absolute end once the idle end would come later', () => {
        expect(expiresAtOf({ createdAt: T0, lastUsedAt: T0 + 23 * DAY })).toBe(T0 + 30 * DAY);
        expect(expiresAtOf({ createdAt: T0, lastUsedAt: T0 + 29 * DAY })).toBe(T0 + 30 * DAY);
      });
    });

    describe('isExpired', () => {
      it('is live until one millisecond before the idle end, expired at it', () => {
        expect(isExpired(guest(), T0)).toBe(false);
        expect(isExpired(guest(), T0 + IDLE_LIFETIME_MS - 1)).toBe(false);
        expect(isExpired(guest(), T0 + IDLE_LIFETIME_MS)).toBe(true);
        expect(isExpired(guest(), T0 + IDLE_LIFETIME_MS + 1)).toBe(true);
      });

      it('is live until one millisecond before the absolute end, expired at it, however recent the use', () => {
        const used = personal({ lastUsedAt: T0 + 29 * DAY, expiresAt: T0 + 30 * DAY });
        expect(isExpired(used, T0 + ABSOLUTE_LIFETIME_MS - 1)).toBe(false);
        expect(isExpired(used, T0 + ABSOLUTE_LIFETIME_MS)).toBe(true);
      });

      it('goes by createdAt and lastUsedAt, not by a stored expiresAt that says later', () => {
        expect(isExpired(guest({ expiresAt: T0 + 365 * DAY }), T0 + IDLE_LIFETIME_MS)).toBe(true);
        expect(isExpired(personal({ lastUsedAt: T0 + 29 * DAY, expiresAt: T0 + 36 * DAY }), T0 + 30 * DAY)).toBe(true);
      });

      it('takes a record written up to MAX_CLOCK_SKEW_MS ahead of now (another instance\'s clock)', () => {
        expect(isExpired(guest(), T0 - MAX_CLOCK_SKEW_MS)).toBe(false);
        const used = guest({ lastUsedAt: T0 + DAY, expiresAt: T0 + 8 * DAY });
        expect(isExpired(used, T0 + DAY - MAX_CLOCK_SKEW_MS)).toBe(false);
      });

      it.each([
        ['a createdAt more than MAX_CLOCK_SKEW_MS ahead', guest(), T0 - MAX_CLOCK_SKEW_MS - 1],
        ['a lastUsedAt more than MAX_CLOCK_SKEW_MS ahead',
          guest({ lastUsedAt: T0 + DAY, expiresAt: T0 + 8 * DAY }), T0 + DAY - MAX_CLOCK_SKEW_MS - 1],
        ['times in microseconds', guest({
          createdAt: T0 * 1000, lastUsedAt: T0 * 1000, expiresAt: T0 * 1000 + IDLE_LIFETIME_MS,
        }), T0],
      ])('takes a record with %s for expired', (name, record, now) => {
        expect(isExpired(record, now)).toBe(true);
      });

      it.each([
        ['null', null],
        ['a string', 'guest'],
        ['an unknown kind', guest({ kind: 'admin' })],
        ['no createdAt', guest({ createdAt: undefined })],
        ['a createdAt that is a string', guest({ createdAt: String(T0) })],
        ['no lastUsedAt', guest({ lastUsedAt: undefined })],
        ['a lastUsedAt that is not finite', guest({ lastUsedAt: Infinity })],
        ['a lastUsedAt before createdAt', guest({ lastUsedAt: T0 - 1 })],
        ['no expiresAt', guest({ expiresAt: undefined })],
        ['an expiresAt earlier than the derived one', guest({ expiresAt: T0 + DAY })],
        ['an expiresAt later than the derived one', guest({ expiresAt: T0 + IDLE_LIFETIME_MS + 1 })],
        ['an expiresAt that is a string', guest({ expiresAt: String(T0 + IDLE_LIFETIME_MS) })],
        ['an expiresAt that is an object', guest({ expiresAt: { at: T0 + IDLE_LIFETIME_MS } })],
        ['a personal session without e-mail', personal({ email: undefined })],
        ['a personal session with an e-mail not normalized', personal({ email: 'Pilot@Example.com' })],
        ['a personal session with a sub that is no string', personal({ sub: 42 })],
        ['a guest session with an e-mail', guest({ email: 'pilot@example.com' })],
        ['a kiosk session with a sub', guest({ kind: 'kiosk', sub: SUB })],
        ['a guest session without grant', guest({ grant: undefined })],
        ['a kiosk session with a malformed grant', guest({ kind: 'kiosk', grant: 'guest-access-token' })],
        ['a personal session with a grant', personal({ grant: GRANT })],
      ])('takes a malformed record (%s) for expired', (name, record) => {
        expect(isExpired(record, T0 + 1)).toBe(true);
      });
    });

    describe('needsTouch', () => {
      it('touches only once the last use is a touch interval ago', () => {
        expect(needsTouch(guest(), T0)).toBe(false);
        expect(needsTouch(guest(), T0 + TOUCH_INTERVAL_MS - 1)).toBe(false);
        expect(needsTouch(guest(), T0 + TOUCH_INTERVAL_MS)).toBe(true);
        expect(needsTouch(guest(), T0 + 3 * DAY)).toBe(true);
      });
    });

    describe('touchOf', () => {
      it('gives lastUsedAt now and the expiry that follows from it', () => {
        expect(touchOf(guest(), T0 + 2 * HOUR)).toEqual({
          lastUsedAt: T0 + 2 * HOUR, expiresAt: T0 + 2 * HOUR + IDLE_LIFETIME_MS,
        });
      });

      it('never extends past the absolute end', () => {
        expect(touchOf(personal({ lastUsedAt: T0 + 20 * DAY }), T0 + 25 * DAY)).toEqual({
          lastUsedAt: T0 + 25 * DAY, expiresAt: T0 + ABSOLUTE_LIFETIME_MS,
        });
      });

      it('changes nothing but lastUsedAt and expiresAt', () => {
        expect(Object.keys(touchOf(personal(), T0 + DAY)).sort()).toEqual(['expiresAt', 'lastUsedAt']);
      });
    });

    describe('isSharedKind and isCurrentGrant', () => {
      it('takes guest and kiosk for shared kinds, nothing else', () => {
        expect(['guest', 'kiosk', 'personal', 'admin', undefined].map(isSharedKind))
          .toEqual([true, true, false, false, false]);
      });

      it('takes a shared session for current only with the grant of the current access token', () => {
        expect(isCurrentGrant(guest(), GRANT)).toBe(true);
        expect(isCurrentGrant(guest(), OTHER_GRANT)).toBe(false);
        // no access token set (guest access off)
        expect(isCurrentGrant(guest(), null)).toBe(false);
        expect(isCurrentGrant(guest({ grant: undefined }), undefined)).toBe(false);
      });
    });

    describe('sessionViewOf', () => {
      it('gives a personal session\'s kind, e-mail, sub and times', () => {
        expect(sessionViewOf(personal({ lastUsedAt: T0 + DAY, expiresAt: T0 + 8 * DAY }))).toEqual({
          kind: 'personal', email: 'pilot@example.com', sub: SUB,
          createdAt: T0, lastUsedAt: T0 + DAY, expiresAt: T0 + 8 * DAY,
          absoluteExpiresAt: T0 + ABSOLUTE_LIFETIME_MS,
        });
      });

      it('gives the current end, which moves out with use, and the absolute end, which does not', () => {
        const fresh = sessionViewOf(guest());
        const used = sessionViewOf(guest({ lastUsedAt: T0 + 10 * DAY, expiresAt: T0 + 17 * DAY }));
        expect([fresh.expiresAt, fresh.absoluteExpiresAt]).toEqual([T0 + 7 * DAY, T0 + 30 * DAY]);
        expect([used.expiresAt, used.absoluteExpiresAt]).toEqual([T0 + 17 * DAY, T0 + 30 * DAY]);
      });

      it('gives a shared session without e-mail, sub and grant keys', () => {
        const view = sessionViewOf(guest({ kind: 'kiosk' }));
        expect(view).toEqual({
          kind: 'kiosk', createdAt: T0, lastUsedAt: T0, expiresAt: T0 + IDLE_LIFETIME_MS,
          absoluteExpiresAt: T0 + ABSOLUTE_LIFETIME_MS,
        });
        expect(Object.keys(view).sort()).toEqual(['absoluteExpiresAt', 'createdAt', 'expiresAt', 'kind', 'lastUsedAt']);
      });

      it('gives the expiry that follows from the times, not a stored one', () => {
        expect(sessionViewOf(guest({ expiresAt: T0 + 365 * DAY })).expiresAt).toBe(T0 + IDLE_LIFETIME_MS);
      });

      it('never passes on another field of the record (a token or a key stored by mistake)', () => {
        const record = personal({ token: 'plain-token', key: 'a'.repeat(64), hash: 'b'.repeat(64), uid: 'u' });
        const view = sessionViewOf(record);
        expect(Object.keys(view).sort())
          .toEqual(['absoluteExpiresAt', 'createdAt', 'email', 'expiresAt', 'kind', 'lastUsedAt', 'sub']);
        expect(JSON.stringify(view)).not.toMatch(/plain-token|aaaaaaaa|bbbbbbbb/);
      });
    });
  });
});
