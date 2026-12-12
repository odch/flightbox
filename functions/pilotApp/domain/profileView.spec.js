'use strict';

const { profileView } = require('./profileView');

// A stored profile with everything the app may write to /profiles/<uid>.
const STORED = Object.freeze({
  memberNr: '4711',
  email: 'anna.muster@example.com',
  firstname: 'Anna',
  lastname: 'Muster',
  phone: '+41 79 123 45 67',
  language: 'de',
  privacyPolicyAcceptedAt: '2026-03-01T10:00:00.000Z',
  aircrafts: [
    { immatriculation: 'HBKOF', aircraftType: 'C172', aircraftCategory: 'Flugzeug', mtow: 1043 },
    { immatriculation: 'HBSGW', aircraftType: 'DG-800', aircraftCategory: 'Motorsegler', mtow: 525 },
  ],
});

describe('functions', () => {
  describe('pilotApp/domain/profileView', () => {
    it('gives name, phone and aircraft, nothing else', () => {
      expect(profileView(STORED)).toStrictEqual({
        firstname: 'Anna',
        lastname: 'Muster',
        phone: '+41 79 123 45 67',
        aircrafts: [
          { immatriculation: 'HBKOF', aircraftType: 'C172', aircraftCategory: 'Flugzeug', mtow: 1043 },
          { immatriculation: 'HBSGW', aircraftType: 'DG-800', aircraftCategory: 'Motorsegler', mtow: 525 },
        ],
      });
    });

    it('leaves out member number, e-mail, language, privacy and unknown fields, also of aircraft', () => {
      const view = profileView({
        ...STORED,
        privacySettings: { showName: false },
        passkeys: { k1: { name: 'iPhone' } },
        aircrafts: [{ ...STORED.aircrafts[0], owner: 'Anna', remarks: 'private' }],
      });
      const json = JSON.stringify(view);

      expect(Object.keys(view)).toEqual(['firstname', 'lastname', 'phone', 'aircrafts']);
      expect(Object.keys(view.aircrafts[0])).toEqual(['immatriculation', 'aircraftType', 'aircraftCategory', 'mtow']);
      ['4711', 'anna.muster@example.com', 'privacy', '2026-03-01', 'language', 'iPhone', 'owner', 'remarks']
        .forEach(text => expect(json).not.toContain(text));
    });

    it('trims strings and gives empty or missing ones as null', () => {
      expect(profileView({
        firstname: '  Anna ', lastname: '', phone: '   ',
        aircrafts: [{ immatriculation: ' HBKOF ', aircraftType: ' ', aircraftCategory: 7 }],
      })).toStrictEqual({
        firstname: 'Anna',
        lastname: null,
        phone: null,
        aircrafts: [{ immatriculation: 'HBKOF', aircraftType: null, aircraftCategory: null, mtow: null }],
      });
      expect(profileView({ memberNr: '4711' })).toStrictEqual({
        firstname: null, lastname: null, phone: null, aircrafts: [],
      });
    });

    it('leaves out aircraft without an immatriculation and entries that are no aircraft', () => {
      const view = profileView({
        aircrafts: [
          null,
          { aircraftType: 'C172', mtow: 1043 },
          { immatriculation: '  ', aircraftType: 'PA28' },
          'HBXYZ',
          { immatriculation: 'HBKOF' },
        ],
      });

      expect(view.aircrafts).toEqual([
        { immatriculation: 'HBKOF', aircraftType: null, aircraftCategory: null, mtow: null },
      ]);
    });

    it.each([
      [1043, 1043],
      [612.5, 612.5],
      ['1043', null],
      [null, null],
      [undefined, null],
      [Number.NaN, null],
    ])('gives the mtow %p as %p', (mtow, expected) => {
      expect(profileView({ aircrafts: [{ immatriculation: 'HBKOF', mtow }] }).aircrafts[0].mtow).toBe(expected);
    });

    it('reads aircraft stored as an object (a list with gaps) in key order', () => {
      const view = profileView({
        aircrafts: { 0: { immatriculation: 'HBKOF' }, 2: { immatriculation: 'HBSGW' } },
      });

      expect(view.aircrafts.map(aircraft => aircraft.immatriculation)).toEqual(['HBKOF', 'HBSGW']);
    });

    describe('the single-aircraft shape (before `aircrafts`)', () => {
      it('converts the top-level aircraft fields to one aircraft, as migration.ts does', () => {
        expect(profileView({
          firstname: 'Anna',
          immatriculation: 'HBKOF',
          aircraftType: 'C172',
          mtow: 1043,
          aircraftCategory: 'Flugzeug',
        })).toStrictEqual({
          firstname: 'Anna',
          lastname: null,
          phone: null,
          aircrafts: [{ immatriculation: 'HBKOF', aircraftType: 'C172', aircraftCategory: 'Flugzeug', mtow: 1043 }],
        });
      });

      it('leaves the converted aircraft out without an immatriculation', () => {
        expect(profileView({ aircraftType: 'C172', mtow: 1043 }).aircrafts).toEqual([]);
      });

      it('ignores the top-level fields when the profile has `aircrafts`', () => {
        const view = profileView({
          immatriculation: 'HBOLD',
          aircrafts: [{ immatriculation: 'HBNEW' }],
        });

        expect(view.aircrafts.map(aircraft => aircraft.immatriculation)).toEqual(['HBNEW']);
      });
    });

    it.each([
      ['no profile', null],
      ['undefined', undefined],
      ['a string', 'Anna'],
      ['a list', [STORED]],
    ])('gives null for %s', (_, stored) => {
      expect(profileView(stored)).toBeNull();
    });
  });
});
