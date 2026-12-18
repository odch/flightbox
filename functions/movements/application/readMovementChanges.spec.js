/** @jest-environment node */
'use strict';

const { readMovementChanges } = require('./readMovementChanges');
const { ACTORS } = require('../domain/testing/readCases');

const marker = version => ({ read: jest.fn(async () => version), bump: jest.fn() });

describe('functions', () => {
  describe('movements/application/readMovementChanges', () => {
    it.each(['pilot', 'admin', 'reader', 'userWithoutEmail', 'tooLongEmail'])('gives %s the version', async name => {
      const changeMarker = marker(42);

      expect(await readMovementChanges({ changeMarker }, { actor: ACTORS[name] })).toEqual({ ok: true, version: 42 });
      expect(changeMarker.read).toHaveBeenCalledTimes(1);
      expect(changeMarker.read).toHaveBeenCalledWith();
      expect(changeMarker.bump).not.toHaveBeenCalled();
    });

    it('gives 0 as the marker reads it', async () => {
      expect(await readMovementChanges({ changeMarker: marker(0) }, { actor: ACTORS.pilot }))
        .toEqual({ ok: true, version: 0 });
    });

    it.each(['guest', 'kiosk'])('refuses the %s without reading', async name => {
      const changeMarker = marker(42);

      expect(await readMovementChanges({ changeMarker }, { actor: ACTORS[name] }))
        .toEqual({ ok: false, code: 'permission-denied', reason: 'shared-session' });
      expect(changeMarker.read).not.toHaveBeenCalled();
    });

    it('fails when the marker cannot be read', async () => {
      const changeMarker = { read: jest.fn(async () => { throw new Error('down'); }) };

      await expect(readMovementChanges({ changeMarker }, { actor: ACTORS.pilot })).rejects.toThrow('down');
    });
  });
});
