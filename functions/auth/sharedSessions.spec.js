'use strict';

const { SHARED_SESSION_UIDS, isSharedUid } = require('./sharedSessions');

describe('functions', () => {
  describe('auth/sharedSessions', () => {
    it('lists the fixed uids of the guest and kiosk sessions', () => {
      expect(SHARED_SESSION_UIDS).toEqual(['guest', 'kiosk']);
    });

    it('keeps the list frozen', () => {
      expect(Object.isFrozen(SHARED_SESSION_UIDS)).toBe(true);
      expect(() => {
        'use strict';
        SHARED_SESSION_UIDS.push('login:x');
      }).toThrow(TypeError);
      expect(SHARED_SESSION_UIDS).toEqual(['guest', 'kiosk']);
    });

    it.each(['guest', 'kiosk'])('tells %s as a shared session', uid => {
      expect(isSharedUid(uid)).toBe(true);
    });

    it.each([['Guest'], ['KIOSK'], ['guest-uid'], [' guest'], [''], [null], [undefined], ['login:x'], [42], [{}]])(
      'tells %p as a personal or no uid',
      uid => {
        expect(isSharedUid(uid)).toBe(false);
      },
    );
  });
});
