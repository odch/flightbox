/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createRtdbHelpTextStore } = require('./rtdbHelpTextStore');

function fakeDb(stored) {
  const ref = {
    once: jest.fn(async () => ({ val: () => stored })),
    set: jest.fn(async () => undefined),
  };
  return { ref: jest.fn(() => ref), node: ref };
}

describe('functions', () => {
  describe('settings/adapters/rtdbHelpTextStore', () => {
    it('loads the stored value of /settings/helpText', async () => {
      const db = fakeDb('Hallo');

      expect(await createRtdbHelpTextStore({ db: () => db }).loadHelpText()).toBe('Hallo');
      expect(db.ref).toHaveBeenCalledWith('/settings/helpText');
      expect(db.node.once).toHaveBeenCalledWith('value');
    });

    it('loads null without a stored value', async () => {
      expect(await createRtdbHelpTextStore({ db: () => fakeDb(null) }).loadHelpText()).toBeNull();
    });

    it('saves the text to /settings/helpText', async () => {
      const db = fakeDb(null);

      await createRtdbHelpTextStore({ db: () => db }).saveHelpText('Hallo');

      expect(db.ref).toHaveBeenCalledWith('/settings/helpText');
      expect(db.node.set).toHaveBeenCalledWith('Hallo');
    });

    it('removes the text when saving null', async () => {
      const db = fakeDb('Hallo');

      await createRtdbHelpTextStore({ db: () => db }).saveHelpText(null);

      expect(db.node.set).toHaveBeenCalledWith(null);
    });

    it('uses the database of the Admin SDK by default', async () => {
      const db = fakeDb('Hallo');
      getDatabase.mockReturnValue(db);

      expect(await createRtdbHelpTextStore().loadHelpText()).toBe('Hallo');
    });
  });
});
