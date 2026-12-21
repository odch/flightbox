import {REDACTED, sanitizeAction} from './devToolsSanitizer';
import * as actions from '../modules/auth/actions';

// A bearer of the shape of a session token (43 characters)
const BEARER = 'Q7xZ0pLk9mN2vB4cR8sT1uW3yA5dF6gH-jKqwertyu';

describe('util/devToolsSanitizer', () => {
  it.each([
    ['a sign-in', actions.requestFirebaseAuthentication(BEARER, actions.centralSignInFailure())],
    ['a shared sign-in', actions.requestFirebaseAuthentication(BEARER, actions.guestTokenAuthenticationFailure(), true)],
    ['a guest access token', actions.authenticateAsGuest(BEARER)],
    ['a kiosk access token', actions.authenticateAsKiosk(BEARER)],
  ])('records %s without its token', (_name, action: any) => {
    const recorded: any = sanitizeAction(action);

    expect(JSON.stringify(recorded)).not.toContain(BEARER);
    expect(recorded.payload.token).toBe(REDACTED);
    expect(recorded.type).toBe(action.type);
    // the rest of the payload as it was
    expect({...recorded.payload, token: action.payload.token}).toEqual(action.payload);
  });

  it('leaves the action itself unchanged (the store and the sagas get it)', () => {
    const action = actions.requestFirebaseAuthentication(BEARER, actions.centralSignInFailure());

    sanitizeAction(action);

    expect(action.payload.token).toBe(BEARER);
  });

  it('records any other action as it is', () => {
    const action = actions.markAuthenticationInitialized();

    expect(sanitizeAction(action)).toBe(action);
  });
});
