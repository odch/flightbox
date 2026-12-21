'use strict';

const {
  T0, SUB, PERSONAL, setup, spiedStore, sessionRecord,
} = require('./testing/sessionsSetup');
const { issueSession } = require('./issueSession');
const { InvalidSessionRequest } = require('../domain/errors');
const { REASONS, IDLE_LIFETIME_MS, ABSOLUTE_LIFETIME_MS } = require('../domain/session');
const { sessionKeyOf, isSessionKey, isWellFormedToken } = require('../domain/sessionToken');

// Starting an instance session (PR FA2, not wired yet).

describe('functions', () => {
  describe('sessions/application/issueSession', () => {
    it('gives a well-formed token and the view of the new session', async () => {
      const { issue } = setup();
      const { token, session } = await issue(PERSONAL);

      expect(isWellFormedToken(token)).toBe(true);
      expect(session).toEqual({
        kind: 'personal', email: 'pilot@example.com', sub: SUB,
        createdAt: T0, lastUsedAt: T0, expiresAt: T0 + IDLE_LIFETIME_MS,
        absoluteExpiresAt: T0 + ABSOLUTE_LIFETIME_MS,
      });
    });

    it('takes 32 bytes of the randomBytes port for the token', async () => {
      const { issue, ports } = setup();
      await issue({ kind: 'guest' });
      expect(ports.randomBytes).toHaveBeenCalledTimes(1);
      expect(ports.randomBytes).toHaveBeenCalledWith(32);
    });

    it('stores the record under the SHA-256 of the token, and never the token', async () => {
      const { issue, store } = setup();
      const { token } = await issue(PERSONAL);
      const contents = store.contents();

      expect(Object.keys(contents)).toEqual([sessionKeyOf(token)]);
      expect(contents[sessionKeyOf(token)]).toEqual({
        kind: 'personal', email: 'pilot@example.com', sub: SUB,
        createdAt: T0, lastUsedAt: T0, expiresAt: T0 + IDLE_LIFETIME_MS,
      });
      expect(JSON.stringify(contents)).not.toContain(token);
    });

    it('stores a guest or kiosk session without e-mail and sub', async () => {
      const { issue, store } = setup();
      const guest = await issue({ kind: 'guest' });
      const kiosk = await issue({ kind: 'kiosk' });

      expect(store.contents()).toEqual({
        [sessionKeyOf(guest.token)]: sessionRecord('guest', T0),
        [sessionKeyOf(kiosk.token)]: sessionRecord('kiosk', T0),
      });
      expect(guest.session).toEqual({
        kind: 'guest', createdAt: T0, lastUsedAt: T0, expiresAt: T0 + IDLE_LIFETIME_MS,
        absoluteExpiresAt: T0 + ABSOLUTE_LIFETIME_MS,
      });
    });

    it('gives a different token every time', async () => {
      const { issue, store } = setup();
      const tokens = [];
      for (let i = 0; i < 20; i++) {
        tokens.push((await issue({ kind: 'kiosk' })).token);
      }
      expect(new Set(tokens).size).toBe(20);
      expect(Object.keys(store.contents())).toHaveLength(20);
    });

    it('the view it gives holds neither the token nor its hash', async () => {
      const { issue } = setup();
      const { token, session } = await issue(PERSONAL);
      const text = JSON.stringify(session);
      expect(text).not.toContain(token);
      expect(text).not.toContain(sessionKeyOf(token));
    });

    it.each([
      ['an unknown kind', { kind: 'admin' }, REASONS.UNKNOWN_KIND],
      ['a personal session without e-mail', { kind: 'personal', sub: SUB }, REASONS.INVALID_EMAIL],
      ['a personal session with an invalid e-mail', { kind: 'personal', email: 'pilot' }, REASONS.INVALID_EMAIL],
      ['an e-mail on a guest session', { kind: 'guest', email: 'pilot@example.com' }, REASONS.EMAIL_ON_SHARED],
      ['a sub on a kiosk session', { kind: 'kiosk', sub: SUB }, REASONS.SUB_ON_SHARED],
      ['a sub that is no string', { kind: 'personal', email: 'pilot@example.com', sub: 7 }, REASONS.INVALID_SUB],
    ])('refuses %s, without storing or drawing a token', async (name, request, reason) => {
      const store = spiedStore();
      const { issue, ports } = setup({ store });

      await expect(issue(request)).rejects.toBeInstanceOf(InvalidSessionRequest);
      await expect(issue(request)).rejects.toMatchObject({ name: 'InvalidSessionRequest', reason });
      expect(store.create).not.toHaveBeenCalled();
      expect(ports.randomBytes).not.toHaveBeenCalled();
      expect(store.contents()).toEqual({});
    });

    it('names no e-mail in the error of a refused request', async () => {
      const { issue } = setup();
      const error = await issue({ kind: 'guest', email: 'secret.pilot@example.com' }).catch(e => e);
      expect(error).toBeInstanceOf(InvalidSessionRequest);
      expect(`${error.message} ${error.stack}`).not.toContain('secret.pilot');
    });

    it('refuses random bytes of the wrong length, without storing', async () => {
      const store = spiedStore();
      const { ports } = setup({ store });
      await expect(issueSession({ ...ports, randomBytes: () => Buffer.alloc(16, 1), request: { kind: 'guest' } }))
        .rejects.toThrow();
      expect(store.create).not.toHaveBeenCalled();
    });

    it('only ever stores keys that are session keys', async () => {
      const { issue, store } = setup();
      await issue(PERSONAL);
      await issue({ kind: 'guest' });
      Object.keys(store.contents()).forEach(key => expect(isSessionKey(key)).toBe(true));
    });
  });
});
