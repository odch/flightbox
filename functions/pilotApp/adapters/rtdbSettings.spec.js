/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { createRtdbSettings } = require('./rtdbSettings');

describe('functions', () => {
  describe('pilotApp/adapters/rtdbSettings', () => {
    const dbWith = value => {
      const ref = jest.fn(() => ({ once: jest.fn(async () => ({ val: () => value })) }));
      return { db: () => ({ ref }), ref };
    };

    it('reads the privacy policy link the admins set', async () => {
      const { db, ref } = dbWith('https://lsxy.ch/datenschutz');

      expect(await createRtdbSettings({ db }).privacyPolicyUrl()).toBe('https://lsxy.ch/datenschutz');
      expect(ref).toHaveBeenCalledWith('/settings/privacyPolicyUrl');
    });

    it('answers null when none is set', async () => {
      expect(await createRtdbSettings(dbWith(null)).privacyPolicyUrl()).toBeNull();
    });
  });
});
