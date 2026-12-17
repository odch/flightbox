'use strict';

const { getSession } = require('./getSession');

const DEFAULTS = Object.freeze({
  admin: false,
  readAccess: false,
  links: true,
  hintsDismissable: true,
  movementDetectionVisible: false,
});

const actorOf = overrides => ({
  uid: 'operator-uid',
  email: 'operator@example.com',
  emailVerified: true,
  isAdmin: false,
  isGuest: false,
  isKiosk: false,
  ...overrides,
});

function ports({ login = null, listed = false } = {}) {
  return {
    loginStore: { loadLogin: jest.fn(async () => login) },
    readAccessList: { isListed: jest.fn(async () => listed) },
  };
}

describe('functions', () => {
  describe('account/application/getSession', () => {
    it('answers the flags of a listed login on a project with personal logins', async () => {
      const { loginStore, readAccessList } = ports({ login: { links: false }, listed: true });

      expect(
        await getSession({ actor: actorOf(), policy: { personalLogins: true }, loginStore, readAccessList }),
      ).toEqual({ ok: true, session: { ...DEFAULTS, links: false, readAccess: true } });
      expect(loginStore.loadLogin).toHaveBeenCalledTimes(1);
      expect(loginStore.loadLogin).toHaveBeenCalledWith('operator-uid');
      expect(readAccessList.isListed).toHaveBeenCalledTimes(1);
      expect(readAccessList.isListed).toHaveBeenCalledWith('operator@example.com');
    });

    it('answers an unlisted login without read access', async () => {
      const { loginStore, readAccessList } = ports({ login: { admin: true }, listed: false });

      expect(
        await getSession({ actor: actorOf(), policy: { personalLogins: true }, loginStore, readAccessList }),
      ).toEqual({ ok: true, session: { ...DEFAULTS, admin: true } });
    });

    it('does not check the list on a project with shared access', async () => {
      const { loginStore, readAccessList } = ports({ login: { movementDetectionVisible: true }, listed: true });

      expect(
        await getSession({ actor: actorOf(), policy: { personalLogins: false }, loginStore, readAccessList }),
      ).toEqual({ ok: true, session: { ...DEFAULTS, movementDetectionVisible: true } });
      expect(readAccessList.isListed).not.toHaveBeenCalled();
      expect(loginStore.loadLogin).toHaveBeenCalledWith('operator-uid');
    });

    it('does not check the list for an unverified address', async () => {
      const { loginStore, readAccessList } = ports({ listed: true });

      expect(
        await getSession({
          actor: actorOf({ emailVerified: false }),
          policy: { personalLogins: true },
          loginStore,
          readAccessList,
        }),
      ).toEqual({ ok: true, session: DEFAULTS });
      expect(readAccessList.isListed).not.toHaveBeenCalled();
    });

    it.each([
      ['guest', { uid: 'guest', isGuest: true }],
      ['kiosk', { uid: 'kiosk', isKiosk: true }],
    ])('loads the login record of the %s session, never the list', async (uid, overrides) => {
      const { loginStore, readAccessList } = ports({ login: { links: false, hintsDismissable: false }, listed: true });

      expect(
        await getSession({
          actor: actorOf({ email: 'listed@example.com', ...overrides }),
          policy: { personalLogins: true },
          loginStore,
          readAccessList,
        }),
      ).toEqual({ ok: true, session: { ...DEFAULTS, links: false, hintsDismissable: false } });
      expect(loginStore.loadLogin).toHaveBeenCalledWith(uid);
      expect(readAccessList.isListed).not.toHaveBeenCalled();
    });

    it.each([[''], ['a.b'], ['a/b'], ['a#b'], ['a$b'], ['a[b]']])(
      'does not load a login record for the uid %p',
      async uid => {
        const { loginStore, readAccessList } = ports({ login: { admin: true }, listed: true });

        expect(
          await getSession({ actor: actorOf({ uid }), policy: { personalLogins: true }, loginStore, readAccessList }),
        ).toEqual({ ok: true, session: { ...DEFAULTS, readAccess: true } });
        expect(loginStore.loadLogin).not.toHaveBeenCalled();
      },
    );

    it('loads the login record and checks the list at the same time', async () => {
      let resolveLogin;
      const loginStore = { loadLogin: jest.fn(() => new Promise(resolve => { resolveLogin = resolve; })) };
      const readAccessList = { isListed: jest.fn(async () => true) };

      const session = getSession({ actor: actorOf(), policy: { personalLogins: true }, loginStore, readAccessList });
      await Promise.resolve();

      expect(loginStore.loadLogin).toHaveBeenCalled();
      expect(readAccessList.isListed).toHaveBeenCalled();
      resolveLogin({ admin: true });
      expect(await session).toEqual({ ok: true, session: { ...DEFAULTS, admin: true, readAccess: true } });
    });

    it('rejects when the login store fails', async () => {
      const { loginStore, readAccessList } = ports();
      loginStore.loadLogin.mockRejectedValue(new Error('database down'));

      await expect(
        getSession({ actor: actorOf(), policy: { personalLogins: true }, loginStore, readAccessList }),
      ).rejects.toThrow('database down');
    });

    it('rejects when the list fails', async () => {
      const { loginStore, readAccessList } = ports();
      readAccessList.isListed.mockRejectedValue(new Error('database down'));

      await expect(
        getSession({ actor: actorOf(), policy: { personalLogins: true }, loginStore, readAccessList }),
      ).rejects.toThrow('database down');
    });
  });
});
