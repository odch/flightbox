'use strict';

const { associationOf, associatedRefOf, associatedMovementView, refId } = require('./associatedMovementView');

const PAIRED = Object.freeze({ key: '-Narr1', type: 'arrival' });

describe('functions', () => {
  describe('movements/domain/associatedMovementView', () => {
    const PILOT = { reader: { all: false }, email: 'pilot@example.com' };
    const ADMIN = { reader: { all: true }, email: 'admin@example.com' };
    const owned = createdBy => new Map([['arrival/-Narr1', createdBy]]);

    describe('associationOf', () => {
      it('takes a stored association or none', () => {
        expect(associationOf(PAIRED)).toEqual({ type: 'arrival', key: '-Narr1' });
        // update() of {type: 'none'} may leave a former key behind
        expect(associationOf({ type: 'none', key: '-Nold' })).toEqual({ type: 'none' });
      });

      it('takes nothing undetermined or malformed', () => {
        [
          undefined,
          null,
          'x',
          {},
          { associatedMovement: null },
          { key: '-N1', type: 'aircraft' },
          { key: '../admins', type: 'arrival' },
          { key: '', type: 'arrival' },
          { key: 7, type: 'arrival' },
          { type: 'arrival' },
        ].forEach(stored => expect(associationOf(stored)).toBeNull());
      });

      it('gives a movement to look up only for a pairing', () => {
        expect(associatedRefOf(PAIRED)).toEqual({ type: 'arrival', key: '-Narr1' });
        expect(associatedRefOf({ type: 'none' })).toBeNull();
        expect(associatedRefOf(null)).toBeNull();
      });
    });

    it('is left out while not determined or malformed', () => {
      expect(associatedMovementView(undefined, { ...PILOT, owners: new Map() })).toBeNull();
      expect(associatedMovementView({ type: 'x', key: 'y' }, { ...ADMIN, owners: null })).toBeNull();
    });

    it('says none when Flightbox found none', () => {
      expect(associatedMovementView({ type: 'none' }, { ...PILOT, owners: null })).toEqual({ type: 'none' });
      expect(associatedMovementView({ type: 'none', key: '-Nold' }, { ...ADMIN, owners: null })).toEqual({ type: 'none' });
    });

    it('gives only the type when the caller may not read the associated movement', () => {
      expect(associatedMovementView(PAIRED, { ...PILOT, owners: owned('other@example.com') })).toEqual({ type: 'arrival' });
      // Unknown owner: denied, missing or failed to read
      expect(associatedMovementView(PAIRED, { ...PILOT, owners: new Map() })).toEqual({ type: 'arrival' });
      expect(associatedMovementView(PAIRED, { ...PILOT, owners: null })).toEqual({ type: 'arrival' });
      // A caller without e-mail owns nothing
      expect(associatedMovementView(PAIRED, { reader: { all: false }, email: null, owners: owned(null) }))
        .toEqual({ type: 'arrival' });
    });

    it('gives type and key of the caller\'s own associated movement', () => {
      expect(associatedMovementView(PAIRED, { ...PILOT, owners: owned('Pilot@Example.com') }))
        .toEqual({ type: 'arrival', key: '-Narr1' });
    });

    it('gives type and key to a caller who may see all', () => {
      expect(associatedMovementView(PAIRED, { ...ADMIN, owners: null })).toEqual({ type: 'arrival', key: '-Narr1' });
    });

    it('keys maps by type and key', () => {
      expect(refId({ type: 'departure', key: '-N1' })).toBe('departure/-N1');
    });
  });
});
