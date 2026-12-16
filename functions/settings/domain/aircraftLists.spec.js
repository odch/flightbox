/** @jest-environment node */
'use strict';

const {
  MAX_REGISTRATIONS,
  registrationOf,
  storedRegistrationOf,
  registrationsFromStore,
  withRegistration,
  withoutRegistration,
} = require('./aircraftLists');

const INVALID = { validationErrors: [{ field: 'registration', reason: 'invalid' }] };

describe('functions', () => {
  describe('settings/domain/aircraftLists', () => {
    it('takes a registration in capitals', () => {
      expect(registrationOf(' hbkof ')).toEqual({ registration: 'HBKOF' });
      expect(registrationOf('D0074')).toEqual({ registration: 'D0074' });
      expect(registrationOf('A'.repeat(20))).toEqual({ registration: 'A'.repeat(20) });
    });

    it.each([[''], ['HB-KOF'], ['HB KOF'], ['A'.repeat(21)], ['HB.KOF'], [null], [42]])(
      'refuses the registration %p to add', value => {
        expect(registrationOf(value)).toEqual(INVALID);
      });

    it('removes a registration exactly as stored, also one of another shape', () => {
      expect(storedRegistrationOf('HB-KOF')).toEqual({ registration: 'HB-KOF' });
      expect(storedRegistrationOf('hbkof')).toEqual({ registration: 'hbkof' });
    });

    it.each([[''], ['a/b'], ['a.b'], ['a#b'], ['a$b'], ['a[b'], ['a\nb'], ['A'.repeat(65)], [null]])(
      'refuses the key %p to remove', value => {
        expect(storedRegistrationOf(value)).toEqual(INVALID);
      });

    it('reads the stored registrations, sorted', () => {
      expect(registrationsFromStore({ HBKOF: true, HBABC: true })).toEqual(['HBABC', 'HBKOF']);
      expect(registrationsFromStore(null)).toEqual([]);
      expect(registrationsFromStore(['HBABC'])).toEqual([]);
      expect(registrationsFromStore('HBABC')).toEqual([]);
    });

    it('adds a registration once', () => {
      expect(withRegistration({ HBABC: true }, 'HBKOF')).toEqual({ HBABC: true, HBKOF: true });
      expect(withRegistration({ HBABC: true }, 'HBABC')).toEqual({ HBABC: true });
      expect(withRegistration(null, 'HBKOF')).toEqual({ HBKOF: true });
    });

    it('leaves a full list as it is', () => {
      const full = Object.fromEntries(Array.from({ length: MAX_REGISTRATIONS }, (_, i) => [`HB${i}`, true]));
      expect(withRegistration(full, 'HBNEW')).toBe(full);
    });

    it('removes a registration, without changing the stored list', () => {
      const stored = { HBABC: true, HBKOF: true };
      expect(withoutRegistration(stored, 'HBABC')).toEqual({ HBKOF: true });
      expect(stored).toEqual({ HBABC: true, HBKOF: true });
      expect(withoutRegistration(stored, 'HBXYZ')).toEqual(stored);
      expect(withoutRegistration(null, 'HBABC')).toEqual({});
    });
  });
});
