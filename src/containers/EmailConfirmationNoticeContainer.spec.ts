import { mapStateToProps } from './EmailConfirmationNoticeContainer';

describe('containers', () => {
  describe('EmailConfirmationNoticeContainer', () => {
    beforeEach(() => {
      (global as any).__CONF__ = { loginForm: 'email' };
    });

    afterEach(() => {
      delete (global as any).__CONF__;
    });

    const stateOf = (data: unknown, authenticated = true) => ({ auth: { authenticated, data } }) as any;

    it('shows the notice to a signed-in pilot whose address is not verified', () => {
      expect(mapStateToProps(stateOf({ uid: 'p', email: 'p@example.com', emailVerified: false })))
        .toEqual({ show: true });
    });

    it('hides it for a verified address and without a session', () => {
      expect(mapStateToProps(stateOf({ uid: 'p', email: 'p@example.com', emailVerified: true })))
        .toEqual({ show: false });
      expect(mapStateToProps(stateOf(undefined, false))).toEqual({ show: false });
    });
  });
});
