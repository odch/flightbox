/** @jest-environment node */
'use strict';

const { createRtdbOperatorFlags } = require('./rtdbOperatorFlags');
const { createFakeDb } = require('../testing/fakeDb');

describe('functions', () => {
  describe('movementDetections/adapters/rtdbOperatorFlags', () => {
    const db = () => createFakeDb({
      logins: {
        'admin-uid': { movementDetectionVisible: true, admin: true },
        'string-uid': { movementDetectionVisible: 'true' },
        'one-uid': { movementDetectionVisible: 1 },
        'off-uid': { movementDetectionVisible: false },
        'noflag-uid': { admin: true },
      },
    });

    it('reads the flag of the login at its fixed path', async () => {
      const fake = db();
      expect(await createRtdbOperatorFlags(fake).loadVisibleFlag('admin-uid')).toBe(true);
      expect(fake.log.reads).toEqual(['/logins/admin-uid/movementDetectionVisible']);
      expect(fake.log.queries).toEqual([]);
      expect(fake.log.writes).toEqual([]);
    });

    it.each([['string-uid'], ['one-uid'], ['off-uid'], ['noflag-uid'], ['unknown-uid']])(
      'answers false for %s (only true counts)', async uid => {
        const fake = db();
        expect(await createRtdbOperatorFlags(fake).loadVisibleFlag(uid)).toBe(false);
        expect(fake.log.reads).toEqual([`/logins/${uid}/movementDetectionVisible`]);
      });

    it.each([[''], ['a/b'], ['a.b'], ['a#b'], ['$a'], ['a[0]'], ['..'], [undefined], [null], [42]])(
      'answers false for the uid %p without any read', async uid => {
        const fake = db();
        expect(await createRtdbOperatorFlags(fake).loadVisibleFlag(uid)).toBe(false);
        expect(fake.log.reads).toEqual([]);
      });

    it('passes a failing read on', async () => {
      const failing = { ref: () => ({ once: async () => { throw new Error('database unavailable'); } }) };
      await expect(createRtdbOperatorFlags(failing).loadVisibleFlag('admin-uid')).rejects.toThrow('database unavailable');
    });
  });
});
