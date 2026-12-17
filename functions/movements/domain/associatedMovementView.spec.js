'use strict';

const {
  associationOf, associatedRefOf, associatedMovementView, positionOf, refId, timeOf,
} = require('./associatedMovementView');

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

    describe('position', () => {
      const AT = Date.parse('2026-12-14T13:08:00.000Z');
      const times = ms => new Map([['arrival/-Narr1', ms]]);

      it('says whether the associated movement lies before or after, readable or not', () => {
        // A visiting aircraft: its departure with the arrival before it (its stay)
        expect(associatedMovementView(PAIRED, { ...PILOT, owners: owned('other@example.com'), at: AT, times: times(AT - 1) }))
          .toEqual({ type: 'arrival', position: 'before' });
        expect(associatedMovementView(PAIRED, { ...ADMIN, owners: null, at: AT, times: times(AT + 60000) }))
          .toEqual({ type: 'arrival', key: '-Narr1', position: 'after' });
      });

      it('is left out when a time is unknown or both are the same', () => {
        expect(associatedMovementView(PAIRED, { ...ADMIN, owners: null, at: AT, times: new Map() }))
          .toEqual({ type: 'arrival', key: '-Narr1' });
        expect(associatedMovementView(PAIRED, { ...ADMIN, owners: null, times: times(AT) }))
          .toEqual({ type: 'arrival', key: '-Narr1' });
        expect(associatedMovementView(PAIRED, { ...ADMIN, owners: null, at: AT, times: times(AT) }))
          .toEqual({ type: 'arrival', key: '-Narr1' });
        expect(positionOf(AT, NaN)).toBeNull();
        expect(positionOf(NaN, AT)).toBeNull();
      });

      it('takes a movement\'s time from its negative timestamp', () => {
        expect(timeOf({ negativeTimestamp: -AT })).toBe(AT);
        expect(timeOf({})).toBeNaN();
        expect(timeOf(null)).toBeNaN();
      });
    });

    it('keys maps by type and key', () => {
      expect(refId({ type: 'departure', key: '-N1' })).toBe('departure/-N1');
    });
  });
});
