'use strict';

const {
  LIMITS,
  REASONS,
  profileView,
  profileChangesOf,
  aircraftOf,
  aircraftReplacementOf,
  immatriculationOf,
  withChanges,
  withAircraftAdded,
  withAircraftUpdated,
  withAircraftRemoved,
  withPrivacyPolicyAccepted,
} = require('./profile');
const pilotApp = require('../../pilotApp/domain/profileView');
const { CATEGORIES } = require('../../aircraftCategories');
const {
  ACCEPTED_EMAILS, REFUSED_EMAILS, REFUSED_CHARACTERS, EMAILS_WITH_BLANKS, PROBED_EMAILS, LONG_EMAILS, inEveryPlace,
  isSignInEmail,
} = require('../../auth/testing/emailCases');

// The transforms must not change what they are given
function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

const C172 = { immatriculation: 'HBKOF', aircraftType: 'C172', mtow: 1043, aircraftCategory: 'Flugzeug' };
const DG800 = { immatriculation: 'HBSGW', aircraftType: 'DG-800', mtow: 525, aircraftCategory: 'Motorsegler' };
const PA28 = { immatriculation: 'HBPAA', aircraftType: 'PA28', mtow: 1157, aircraftCategory: 'Flugzeug' };

const FULL = {
  memberNr: '4711',
  email: 'max@example.com',
  firstname: 'Max',
  lastname: 'Muster',
  phone: '0791234567',
  language: 'de',
  privacyPolicyAcceptedAt: '2026-12-01T10:00:00.000Z',
  centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
  aircrafts: [C172, DG800],
};

// The single-aircraft shape of before `aircrafts`
const LEGACY = { firstname: 'Anna', ...C172 };
// A list with a gap, as the database returns it
const GAPS = { firstname: 'Anna', aircrafts: { 0: DG800, 3: C172 } };

const view = aircraft => ({
  immatriculation: aircraft.immatriculation,
  aircraftType: aircraft.aircraftType === undefined ? null : aircraft.aircraftType,
  mtow: aircraft.mtow === undefined ? null : aircraft.mtow,
  aircraftCategory: aircraft.aircraftCategory === undefined ? null : aircraft.aircraftCategory,
});

const registrations = count =>
  Array.from({ length: count }, (_, index) => ({ immatriculation: `HB${String(index).padStart(3, '0')}` }));

describe('functions', () => {
  describe('account/domain/profile', () => {
    it('has the documented limits and reasons', () => {
      expect(LIMITS).toEqual({
        memberNr: 50,
        email: 254,
        name: 100,
        phone: 30,
        immatriculation: 20,
        aircraftType: 20,
        aircrafts: 50,
      });
      expect(REASONS).toEqual({
        sharedSession: 'shared-session',
        aircraftNotFound: 'aircraft-not-found',
        tooManyAircraft: 'too-many-aircraft',
        unsupportedUid: 'unsupported-uid',
      });
    });

    describe('profileView', () => {
      it.each([[null], [undefined], ['profile'], [42], [true]])('answers %p as an empty profile', stored => {
        expect(profileView(stored)).toEqual({});
      });

      it('answers a full profile with the whitelisted keys', () => {
        expect(profileView(deepFreeze(JSON.parse(JSON.stringify(FULL))))).toEqual({
          memberNr: '4711',
          email: 'max@example.com',
          firstname: 'Max',
          lastname: 'Muster',
          phone: '0791234567',
          language: 'de',
          privacyPolicyAcceptedAt: '2026-12-01T10:00:00.000Z',
          centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
          aircrafts: [C172, DG800],
        });
      });

      it.each(['memberNr', 'email', 'firstname', 'lastname', 'phone'])('returns %s raw when it is a string', field => {
        expect(profileView({ [field]: ' Max  ' })).toEqual({ [field]: ' Max  ' });
        expect(profileView({ [field]: '' })).toEqual({ [field]: '' });
      });

      it.each(['memberNr', 'email', 'firstname', 'lastname', 'phone'])('leaves %s out when it is no string', field => {
        expect(profileView({ [field]: 4711 })).toEqual({});
        expect(profileView({ [field]: true })).toEqual({});
        expect(profileView({ [field]: { value: 'x' } })).toEqual({});
      });

      it.each([
        ['de', { language: 'de' }],
        ['en', { language: 'en' }],
        ['fr', {}],
        ['DE', {}],
        ['', {}],
        [1, {}],
      ])('takes the language %p as %p', (language, expected) => {
        expect(profileView({ language })).toEqual(expected);
      });

      it('returns the privacy and central profile timestamps when they are strings', () => {
        expect(
          profileView({
            privacyPolicyAcceptedAt: '2026-12-01T10:00:00.000Z',
            centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
          }),
        ).toEqual({
          privacyPolicyAcceptedAt: '2026-12-01T10:00:00.000Z',
          centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
        });
        expect(profileView({ privacyPolicyAcceptedAt: 1765000000000, centralProfileSyncedAt: true })).toEqual({});
      });

      it('never returns unknown keys or the legacy aircraft fields', () => {
        expect(
          profileView({
            firstname: 'Max',
            uid: 'alice-uid',
            centralProfileEditUrl: 'https://app.example.com/profile',
            admin: true,
            aircrafts: [C172],
            immatriculation: 'HBXXX',
            aircraftType: 'X',
            mtow: 1,
            aircraftCategory: 'Flugzeug',
          }),
        ).toEqual({ firstname: 'Max', aircrafts: [C172] });
      });

      it('answers a profile of the single-aircraft shape with a list of one', () => {
        expect(profileView(LEGACY)).toEqual({ firstname: 'Anna', aircrafts: [C172] });
        expect(profileView({ immatriculation: 'HBKOF', mtow: 1043 })).toEqual({
          aircrafts: [{ immatriculation: 'HBKOF', aircraftType: null, mtow: 1043, aircraftCategory: null }],
        });
      });

      it('takes the list when a profile has both shapes', () => {
        expect(profileView({ ...C172, aircrafts: [DG800] })).toEqual({ aircrafts: [DG800] });
      });

      it('takes a list with gaps in its stored order', () => {
        expect(profileView(GAPS)).toEqual({ firstname: 'Anna', aircrafts: [DG800, C172] });
      });

      it('keeps the stored order of a list', () => {
        expect(profileView({ aircrafts: [DG800, PA28, C172] }).aircrafts).toEqual([DG800, PA28, C172]);
      });

      it('drops aircraft without a registration and entries that are no objects', () => {
        expect(
          profileView({
            aircrafts: [
              { aircraftType: 'C172', mtow: 1043 },
              { immatriculation: '', aircraftType: 'X' },
              { immatriculation: 42 },
              'HBKOF',
              null,
              7,
              DG800,
            ],
          }),
        ).toEqual({ aircrafts: [DG800] });
      });

      it('gives each aircraft exactly the four fields, null where not set or odd', () => {
        expect(
          profileView({
            aircrafts: [
              { immatriculation: 'HBKOF', owner: 'Max', publicKey: 'x' },
              { immatriculation: 'HBSGW', aircraftType: 7, mtow: '1000', aircraftCategory: false },
              { immatriculation: 'HBPAA', mtow: NaN },
              { immatriculation: 'HBZZZ', mtow: Infinity },
            ],
          }),
        ).toEqual({
          aircrafts: [
            { immatriculation: 'HBKOF', aircraftType: null, mtow: null, aircraftCategory: null },
            { immatriculation: 'HBSGW', aircraftType: null, mtow: null, aircraftCategory: null },
            { immatriculation: 'HBPAA', aircraftType: null, mtow: null, aircraftCategory: null },
            { immatriculation: 'HBZZZ', aircraftType: null, mtow: null, aircraftCategory: null },
          ],
        });
      });

      it('leaves aircrafts out when no aircraft remains', () => {
        expect(profileView({ firstname: 'Max', aircrafts: [] })).toEqual({ firstname: 'Max' });
        expect(profileView({ firstname: 'Max', aircrafts: [{ aircraftType: 'X' }] })).toEqual({ firstname: 'Max' });
        expect(profileView({ firstname: 'Max', mtow: 1000 })).toEqual({ firstname: 'Max' });
      });

      // The fixtures of src/modules/profile/profileView.parity.spec.js (a
      // client spec, not importable here): the web app shows the aircraft
      // the pilot app takes over.
      describe('parity with the pilot app', () => {
        const PROFILES = [
          ['a list of aircraft', { firstname: 'Anna', aircrafts: [C172, DG800] }],
          ['a list with a gap (stored as an object)', { aircrafts: { 0: C172, 3: DG800 } }],
          ['the single-aircraft shape', { firstname: 'Anna', ...C172 }],
          ['the single-aircraft shape without a type', { immatriculation: 'HBKOF', mtow: 1043 }],
          ['both shapes (the list counts)', { ...C172, aircrafts: [DG800] }],
          ['no aircraft', { firstname: 'Anna', memberNr: '4711' }],
        ];

        it.each(PROFILES)('%s', (_, stored) => {
          const registrationsOf = aircrafts => (aircrafts || []).map(aircraft => aircraft.immatriculation);
          expect(registrationsOf(profileView(stored).aircrafts)).toEqual(
            registrationsOf(pilotApp.profileView(stored).aircrafts),
          );
        });
      });
    });

    describe('profileChangesOf', () => {
      it('takes each field, trimmed', () => {
        expect(
          profileChangesOf({
            memberNr: ' 4711 ',
            email: ' max@example.com ',
            firstname: ' Max ',
            lastname: 'Muster ',
            phone: ' 079 123 45 67',
            language: 'en',
          }),
        ).toEqual({
          changes: {
            memberNr: '4711',
            email: 'max@example.com',
            firstname: 'Max',
            lastname: 'Muster',
            phone: '079 123 45 67',
            language: 'en',
          },
        });
      });

      it('takes only the fields of the body', () => {
        expect(profileChangesOf({ phone: '079' })).toEqual({ changes: { phone: '079' } });
      });

      it('gives no changes for an empty body', () => {
        expect(profileChangesOf({})).toEqual({ changes: {} });
      });

      it.each(['memberNr', 'email', 'firstname', 'lastname', 'phone', 'language'])('removes %s with null', field => {
        expect(profileChangesOf({ [field]: null })).toEqual({ changes: { [field]: null } });
      });

      it.each(['memberNr', 'email', 'firstname', 'lastname', 'phone'])('removes %s when it is blank', field => {
        expect(profileChangesOf({ [field]: '' })).toEqual({ changes: { [field]: null } });
        expect(profileChangesOf({ [field]: '  \t ' })).toEqual({ changes: { [field]: null } });
      });

      it.each([
        ['memberNr', 50],
        ['firstname', 100],
        ['lastname', 100],
        ['phone', 30],
      ])('takes %s up to %i characters after trimming', (field, limit) => {
        const atLimit = 'x'.repeat(limit);
        expect(profileChangesOf({ [field]: ` ${atLimit} ` })).toEqual({ changes: { [field]: atLimit } });
        expect(profileChangesOf({ [field]: `${atLimit}x` })).toEqual({
          validationErrors: [{ field, reason: 'too-long' }],
        });
      });

      it('takes an address up to 254 characters', () => {
        const atLimit = `${'a'.repeat(242)}@example.com`;
        expect(atLimit).toHaveLength(254);
        expect(profileChangesOf({ email: atLimit })).toEqual({ changes: { email: atLimit } });
        expect(profileChangesOf({ email: `a${atLimit}` })).toEqual({
          validationErrors: [{ field: 'email', reason: 'too-long' }],
        });
      });

      it.each(['max@flugplatz.swiss', 'Max.Muster+fb@LSPL.ch', 'a_b-c@sub.example-domain.com'])(
        'takes the address %s',
        email => {
          expect(profileChangesOf({ email })).toEqual({ changes: { email } });
        },
      );

      it.each(['a@b', 'max@example', 'max muster@example.com', 'max@@example.com', '@example.com', 'max@example.c'])(
        'refuses the address %s',
        email => {
          expect(profileChangesOf({ email })).toEqual({ validationErrors: [{ field: 'email', reason: 'invalid' }] });
        },
      );

      // The web app saves the address of a movement here, which takes every
      // one a pilot can sign in with
      describe('email', () => {
        const INVALID = { validationErrors: [{ field: 'email', reason: 'invalid' }] };

        it.each(ACCEPTED_EMAILS)('takes %s as it is', email => {
          expect(profileChangesOf({ email })).toEqual({ changes: { email } });
        });

        it.each(EMAILS_WITH_BLANKS)('takes one %s, which it removes', (label, email) => {
          expect(profileChangesOf({ email })).toEqual({ changes: { email: 'pilot@example.com' } });
        });

        it.each(REFUSED_EMAILS)('refuses one %s', (label, email) => {
          expect(profileChangesOf({ email })).toEqual(INVALID);
        });

        it.each(REFUSED_CHARACTERS)('refuses one with %j, wherever it stands', character => {
          inEveryPlace(character).forEach(email =>
            expect([email, profileChangesOf({ email })]).toEqual([email, INVALID]));
        });

        it('takes what a pilot can sign in with, and nothing else', () => {
          const takes = email => profileChangesOf({ email }).validationErrors === undefined;

          expect([...PROBED_EMAILS, ...LONG_EMAILS].filter(email => takes(email) !== isSignInEmail(email))).toEqual([]);
        });
      });

      it.each([['fr'], ['DE'], [''], [' de '], [42], [true]])('refuses the language %p', language => {
        expect(profileChangesOf({ language })).toEqual({
          validationErrors: [{ field: 'language', reason: 'not-allowed' }],
        });
      });

      it.each([
        ['memberNr', 4711],
        ['email', true],
        ['firstname', 42],
        ['lastname', ['Muster']],
        ['phone', { number: '079' }],
      ])('refuses %s that is no string', (field, value) => {
        expect(profileChangesOf({ [field]: value })).toEqual({ validationErrors: [{ field, reason: 'not-a-string' }] });
      });

      it.each([
        'uid',
        'centralProfileSyncedAt',
        'privacyPolicyAcceptedAt',
        'aircrafts',
        'immatriculation',
        'aircraftType',
        'mtow',
        'aircraftCategory',
        'admin',
      ])('refuses the field %s', field => {
        expect(profileChangesOf({ firstname: 'Max', [field]: null })).toEqual({
          validationErrors: [{ field, reason: 'unknown-field' }],
        });
      });

      // A lookup by `key in RULES` or `RULES[key]` would find these on
      // Object.prototype; JSON.parse makes __proto__ an own key of the body
      it.each(['toString', 'constructor', 'hasOwnProperty', 'valueOf', '__proto__'])(
        'refuses the field %s of Object.prototype',
        field => {
          const body = JSON.parse(`{"firstname":"Max",${JSON.stringify(field)}:"x"}`);
          expect(Object.keys(body)).toEqual(['firstname', field]);
          expect(profileChangesOf(body)).toEqual({ validationErrors: [{ field, reason: 'unknown-field' }] });
        },
      );

      it('reports each invalid field once, in body key order', () => {
        expect(
          profileChangesOf({
            phone: 'x'.repeat(31),
            firstname: 'Max',
            language: 'fr',
            uid: 'alice-uid',
            lastname: 42,
            email: 'a@b',
          }),
        ).toEqual({
          validationErrors: [
            { field: 'phone', reason: 'too-long' },
            { field: 'language', reason: 'not-allowed' },
            { field: 'uid', reason: 'unknown-field' },
            { field: 'lastname', reason: 'not-a-string' },
            { field: 'email', reason: 'invalid' },
          ],
        });
      });
    });

    describe('aircraftOf', () => {
      it('takes a full aircraft', () => {
        expect(aircraftOf({ ...C172 })).toEqual({ aircraft: C172 });
      });

      it('trims the texts and leaves out absent fields', () => {
        expect(aircraftOf({ immatriculation: ' HBKOF ', aircraftType: ' C172 ' })).toEqual({
          aircraft: { immatriculation: 'HBKOF', aircraftType: 'C172' },
        });
      });

      it('leaves out null and blank optional fields', () => {
        expect(
          aircraftOf({ immatriculation: 'HBKOF', aircraftType: '  ', mtow: null, aircraftCategory: null }),
        ).toEqual({ aircraft: { immatriculation: 'HBKOF' } });
        expect(aircraftOf({ immatriculation: 'HBKOF', aircraftType: null })).toEqual({
          aircraft: { immatriculation: 'HBKOF' },
        });
      });

      it('requires a registration', () => {
        expect(aircraftOf({})).toEqual({ validationErrors: [{ field: 'immatriculation', reason: 'required' }] });
        expect(aircraftOf({ aircraftType: 'C172' })).toEqual({
          validationErrors: [{ field: 'immatriculation', reason: 'required' }],
        });
        expect(aircraftOf({ immatriculation: '   ' })).toEqual({
          validationErrors: [{ field: 'immatriculation', reason: 'required' }],
        });
      });

      it('refuses a registration that is no string', () => {
        expect(aircraftOf({ immatriculation: 42 })).toEqual({
          validationErrors: [{ field: 'immatriculation', reason: 'not-a-string' }],
        });
      });

      // A path segment of dots only is a dot segment, which URLs drop: PUT
      // and DELETE could never address such an aircraft
      it.each([['.'], ['..'], ['...'], [' .. ']])('refuses the registration %p of dots only', immatriculation => {
        expect(aircraftOf({ immatriculation })).toEqual({
          validationErrors: [{ field: 'immatriculation', reason: 'invalid' }],
        });
      });

      it.each([['HB.KOF'], ['.HB'], ['D-EABC.']])('takes the registration %p with dots and more', immatriculation => {
        expect(aircraftOf({ immatriculation })).toEqual({ aircraft: { immatriculation } });
      });

      it('takes a registration up to 20 characters', () => {
        expect(aircraftOf({ immatriculation: ` ${'A'.repeat(20)} ` })).toEqual({
          aircraft: { immatriculation: 'A'.repeat(20) },
        });
        expect(aircraftOf({ immatriculation: 'A'.repeat(21) })).toEqual({
          validationErrors: [{ field: 'immatriculation', reason: 'too-long' }],
        });
      });

      it('takes a type up to 20 characters', () => {
        expect(aircraftOf({ immatriculation: 'HBKOF', aircraftType: 'T'.repeat(20) })).toEqual({
          aircraft: { immatriculation: 'HBKOF', aircraftType: 'T'.repeat(20) },
        });
        expect(aircraftOf({ immatriculation: 'HBKOF', aircraftType: 'Piper PA-28-181 Archer III' })).toEqual({
          validationErrors: [{ field: 'aircraftType', reason: 'too-long' }],
        });
        expect(aircraftOf({ immatriculation: 'HBKOF', aircraftType: 172 })).toEqual({
          validationErrors: [{ field: 'aircraftType', reason: 'not-a-string' }],
        });
      });

      it.each([[0], [-1], ['1000'], [Infinity], [NaN], [true]])('refuses the mtow %p', mtow => {
        expect(aircraftOf({ immatriculation: 'HBKOF', mtow })).toEqual({
          validationErrors: [{ field: 'mtow', reason: 'invalid' }],
        });
      });

      it.each([[1000], [0.5], [1157.5]])('takes the mtow %p', mtow => {
        expect(aircraftOf({ immatriculation: 'HBKOF', mtow })).toEqual({ aircraft: { immatriculation: 'HBKOF', mtow } });
      });

      it('takes every category of the app', () => {
        CATEGORIES.forEach(aircraftCategory => {
          expect(aircraftOf({ immatriculation: 'HBKOF', aircraftCategory })).toEqual({
            aircraft: { immatriculation: 'HBKOF', aircraftCategory },
          });
        });
      });

      it.each(['Rakete', 'flugzeug', 'Aeroplane'])('refuses the category %s', aircraftCategory => {
        expect(aircraftOf({ immatriculation: 'HBKOF', aircraftCategory })).toEqual({
          validationErrors: [{ field: 'aircraftCategory', reason: 'not-allowed' }],
        });
      });

      it('refuses unknown fields', () => {
        expect(aircraftOf({ immatriculation: 'HBKOF', owner: 'Max' })).toEqual({
          validationErrors: [{ field: 'owner', reason: 'unknown-field' }],
        });
      });

      it.each(['toString', 'constructor', 'hasOwnProperty', 'valueOf', '__proto__'])(
        'refuses the field %s of Object.prototype',
        field => {
          const body = JSON.parse(`{"immatriculation":"HBKOF",${JSON.stringify(field)}:"x"}`);
          expect(aircraftOf(body)).toEqual({ validationErrors: [{ field, reason: 'unknown-field' }] });
        },
      );

      it('reports each invalid field once, in body key order', () => {
        expect(aircraftOf({ mtow: 0, immatriculation: ' ', uid: 'x', aircraftCategory: 'Rakete' })).toEqual({
          validationErrors: [
            { field: 'mtow', reason: 'invalid' },
            { field: 'immatriculation', reason: 'required' },
            { field: 'uid', reason: 'unknown-field' },
            { field: 'aircraftCategory', reason: 'not-allowed' },
          ],
        });
      });
    });

    // PUT: a favourite stored before the limit of 20 characters keeps its
    // type when it is sent back unchanged
    describe('aircraftReplacementOf', () => {
      it('takes a type above 20 characters, trimmed, for the check against the replaced aircraft', () => {
        expect(
          aircraftReplacementOf({ immatriculation: 'HBKOF', aircraftType: ' Pilatus PC-6/B2-H4 Porter ', mtow: 2800 }),
        ).toEqual({ aircraft: { immatriculation: 'HBKOF', aircraftType: 'Pilatus PC-6/B2-H4 Porter', mtow: 2800 } });
      });

      it('checks every other field as aircraftOf', () => {
        const bodies = [
          { ...C172 },
          { immatriculation: ' HBKOF ', aircraftType: '  ', mtow: null, aircraftCategory: null },
          { immatriculation: '..' },
          { immatriculation: 'A'.repeat(21) },
          { aircraftType: 'C172' },
          { mtow: 0, immatriculation: ' ', uid: 'x', aircraftCategory: 'Rakete', aircraftType: 172 },
          JSON.parse('{"immatriculation":"HBKOF","__proto__":"x"}'),
        ];
        bodies.forEach(body => {
          expect(aircraftReplacementOf(body)).toEqual(aircraftOf(body));
        });
      });
    });

    describe('immatriculationOf', () => {
      it.each([['HBKOF'], ['A'], ['A'.repeat(20)], ['HB/KOF'], ['HB.KOF'], [' HB ']])('takes %p as it is', param => {
        expect(immatriculationOf(param)).toEqual({ immatriculation: param });
      });

      // As aircraftOf: no registration is dots only
      it.each([[''], ['A'.repeat(21)], [undefined], [null], [42], ['.'], ['..']])('refuses %p', param => {
        expect(immatriculationOf(param)).toEqual({
          validationErrors: [{ field: 'immatriculation', reason: 'invalid' }],
        });
      });
    });

    describe('withChanges', () => {
      it('creates a profile', () => {
        expect(withChanges(null, { firstname: 'Max' })).toEqual({ value: { firstname: 'Max' }, outcome: { ok: true } });
        expect(withChanges('odd', { firstname: 'Max' })).toEqual({ value: { firstname: 'Max' }, outcome: { ok: true } });
      });

      it('keeps every other key of a full profile and deletes the nulls', () => {
        expect(withChanges(deepFreeze({ ...FULL }), { firstname: 'Moritz', phone: null, language: 'en' })).toEqual({
          value: { ...FULL, firstname: 'Moritz', phone: undefined, language: 'en' },
          outcome: { ok: true },
        });
        const { value } = withChanges(deepFreeze({ ...FULL }), { phone: null });
        expect(Object.keys(value)).not.toContain('phone');
      });

      it('keeps the legacy fields and a list with gaps as they are', () => {
        expect(withChanges(deepFreeze({ ...LEGACY }), { lastname: 'Muster' }).value).toEqual({
          ...LEGACY,
          lastname: 'Muster',
        });
        expect(withChanges(deepFreeze(JSON.parse(JSON.stringify(GAPS))), { firstname: null }).value).toEqual({
          aircrafts: { 0: DG800, 3: C172 },
        });
      });

      it('keeps keys the API does not own', () => {
        expect(withChanges(deepFreeze({ foo: 'bar', firstname: 'A' }), { firstname: null }).value).toEqual({
          foo: 'bar',
        });
      });

      it('answers null when nothing is left', () => {
        expect(withChanges(deepFreeze({ firstname: 'A' }), { firstname: null })).toEqual({
          value: null,
          outcome: { ok: true },
        });
        expect(withChanges(null, { firstname: null, phone: null })).toEqual({ value: null, outcome: { ok: true } });
      });

      it('changes nothing without changes', () => {
        expect(withChanges(deepFreeze({ ...FULL }), {})).toEqual({ value: FULL, outcome: { ok: true } });
        expect(withChanges(null, {})).toEqual({ value: null, outcome: { ok: true } });
      });
    });

    describe('withAircraftAdded', () => {
      it.each([
        ['no profile', null, { aircrafts: [PA28] }],
        ['a profile without aircraft', { firstname: 'Anna' }, { firstname: 'Anna', aircrafts: [PA28] }],
        ['the single-aircraft shape', LEGACY, { firstname: 'Anna', aircrafts: [C172, PA28] }],
        ['a list', { aircrafts: [DG800, C172] }, { aircrafts: [C172, PA28, DG800] }],
        ['a list with gaps', GAPS, { firstname: 'Anna', aircrafts: [C172, PA28, DG800] }],
        ['both shapes (the list counts)', { ...C172, aircrafts: [DG800] }, { aircrafts: [PA28, DG800] }],
        ['a full profile', FULL, { ...FULL, aircrafts: [C172, PA28, DG800] }],
      ])('adds to %s, sorted by registration', (_, stored, expected) => {
        expect(withAircraftAdded(deepFreeze(JSON.parse(JSON.stringify(stored))), { ...PA28 })).toEqual({
          value: expected,
          outcome: { ok: true, changed: true },
        });
      });

      it('sorts by registration in German order', () => {
        const { value } = withAircraftAdded(
          { aircrafts: [{ immatriculation: 'HBZZZ' }, { immatriculation: 'DEABC' }] },
          { immatriculation: 'HBAAA' },
        );
        expect(value.aircrafts.map(aircraft => aircraft.immatriculation)).toEqual(['DEABC', 'HBAAA', 'HBZZZ']);
      });

      it('stores only the fields of each aircraft that are set, and drops those without registration', () => {
        expect(
          withAircraftAdded(
            deepFreeze({
              aircrafts: [
                { immatriculation: 'HBSGW', aircraftType: 'DG-800', owner: 'Max', mtow: '525' },
                { aircraftType: 'C172' },
                'HBXXX',
              ],
            }),
            { immatriculation: 'HBKOF' },
          ),
        ).toEqual({
          value: { aircrafts: [{ immatriculation: 'HBKOF' }, { immatriculation: 'HBSGW', aircraftType: 'DG-800' }] },
          outcome: { ok: true, changed: true },
        });
      });

      it('changes nothing for a registration that is listed already', () => {
        expect(
          withAircraftAdded(deepFreeze(JSON.parse(JSON.stringify(FULL))), { immatriculation: 'HBKOF', mtow: 1 }),
        ).toEqual({ value: FULL, outcome: { ok: true, changed: false } });
      });

      it('migrates the single-aircraft shape also when the registration is listed already', () => {
        expect(withAircraftAdded(deepFreeze({ ...LEGACY }), { immatriculation: 'HBKOF' })).toEqual({
          value: { firstname: 'Anna', aircrafts: [C172] },
          outcome: { ok: true, changed: false },
        });
      });

      it('adds the 50th aircraft', () => {
        const stored = deepFreeze({ aircrafts: registrations(49) });
        const { value, outcome } = withAircraftAdded(stored, { immatriculation: 'HBZZZ' });
        expect(outcome).toEqual({ ok: true, changed: true });
        expect(value.aircrafts).toHaveLength(50);
        expect(value.aircrafts[49]).toEqual({ immatriculation: 'HBZZZ' });
      });

      it('refuses a 51st aircraft and keeps the stored value', () => {
        const stored = deepFreeze({ firstname: 'Max', aircrafts: registrations(50) });
        expect(withAircraftAdded(stored, { immatriculation: 'HBZZZ' })).toEqual({
          value: { firstname: 'Max', aircrafts: registrations(50) },
          outcome: { ok: false, code: 'failed-precondition', reason: 'too-many-aircraft' },
        });
      });

      // Exact comparison, as for PUT and DELETE: no case change
      it('adds a registration that differs from a listed one only in case', () => {
        expect(withAircraftAdded(deepFreeze({ aircrafts: [C172] }), { immatriculation: 'hbkof' })).toEqual({
          value: { aircrafts: [{ immatriculation: 'hbkof' }, C172] },
          outcome: { ok: true, changed: true },
        });
      });

      it('answers a listed registration before the limit', () => {
        expect(withAircraftAdded({ aircrafts: registrations(50) }, { immatriculation: 'HB000' }).outcome).toEqual({
          ok: true,
          changed: false,
        });
      });
    });

    describe('withAircraftUpdated', () => {
      it('replaces the aircraft and sorts the list', () => {
        expect(
          withAircraftUpdated(deepFreeze(JSON.parse(JSON.stringify(FULL))), 'HBKOF', {
            immatriculation: 'HBZZZ',
            aircraftType: 'C182',
          }),
        ).toEqual({
          value: { ...FULL, aircrafts: [DG800, { immatriculation: 'HBZZZ', aircraftType: 'C182' }] },
          outcome: { ok: true, changed: true },
        });
      });

      it('replaces the fields of the same registration as a whole', () => {
        expect(
          withAircraftUpdated(deepFreeze({ aircrafts: [C172, DG800] }), 'HBKOF', {
            immatriculation: 'HBKOF',
            aircraftType: 'C172S',
            mtow: 1157,
          }),
        ).toEqual({
          value: { aircrafts: [{ immatriculation: 'HBKOF', aircraftType: 'C172S', mtow: 1157 }, DG800] },
          outcome: { ok: true, changed: true },
        });
      });

      it('changes nothing when the aircraft stays the same', () => {
        expect(withAircraftUpdated(deepFreeze({ aircrafts: [C172, DG800] }), 'HBKOF', { ...C172 })).toEqual({
          value: { aircrafts: [C172, DG800] },
          outcome: { ok: true, changed: false },
        });
      });

      it('changes nothing when another aircraft has the new registration', () => {
        expect(
          withAircraftUpdated(deepFreeze(JSON.parse(JSON.stringify(FULL))), 'HBKOF', { immatriculation: 'HBSGW' }),
        ).toEqual({ value: FULL, outcome: { ok: true, changed: false } });
      });

      it('answers a registration that is not listed as not found', () => {
        const notFound = { ok: false, code: 'not-found', reason: 'aircraft-not-found' };
        expect(withAircraftUpdated(deepFreeze({ ...FULL }), 'HBXXX', { immatriculation: 'HBXXX' })).toEqual({
          value: FULL,
          outcome: notFound,
        });
        expect(withAircraftUpdated(deepFreeze({ ...FULL }), 'hbkof', { immatriculation: 'HBKOF' }).outcome).toEqual(
          notFound,
        );
        expect(withAircraftUpdated(null, 'HBKOF', { immatriculation: 'HBKOF' })).toEqual({
          value: null,
          outcome: notFound,
        });
      });

      it('replaces only the first of two aircraft with the same registration', () => {
        const first = { immatriculation: 'HBKOF', aircraftType: 'A' };
        const second = { immatriculation: 'HBKOF', aircraftType: 'B' };
        expect(
          withAircraftUpdated(deepFreeze({ aircrafts: [first, DG800, second] }), 'HBKOF', { immatriculation: 'HBNEW' }),
        ).toEqual({
          value: { aircrafts: [second, { immatriculation: 'HBNEW' }, DG800] },
          outcome: { ok: true, changed: true },
        });
      });

      it('migrates the single-aircraft shape', () => {
        expect(
          withAircraftUpdated(deepFreeze({ ...LEGACY }), 'HBKOF', { immatriculation: 'HBKOF', aircraftType: 'C182' }),
        ).toEqual({
          value: { firstname: 'Anna', aircrafts: [{ immatriculation: 'HBKOF', aircraftType: 'C182' }] },
          outcome: { ok: true, changed: true },
        });
      });

      describe('a type above 20 characters (stored before the limit)', () => {
        const PORTER = { immatriculation: 'HBFKA', aircraftType: 'Pilatus PC-6/B2-H4 Porter', mtow: 2800 };
        const TOO_LONG = {
          ok: false,
          code: 'invalid-argument',
          validationErrors: [{ field: 'aircraftType', reason: 'too-long' }],
        };

        it('keeps it when the replaced aircraft has it', () => {
          expect(
            withAircraftUpdated(deepFreeze({ aircrafts: [PORTER, DG800] }), 'HBFKA', {
              ...PORTER,
              mtow: 2900,
              aircraftCategory: 'Flugzeug',
            }),
          ).toEqual({
            value: { aircrafts: [{ ...PORTER, mtow: 2900, aircraftCategory: 'Flugzeug' }, DG800] },
            outcome: { ok: true, changed: true },
          });
        });

        it('keeps it, trimmed, when the replaced aircraft has it with blanks around', () => {
          const stored = { ...PORTER, aircraftType: ` ${PORTER.aircraftType} ` };
          expect(withAircraftUpdated(deepFreeze({ aircrafts: [stored] }), 'HBFKA', { ...PORTER })).toEqual({
            value: { aircrafts: [PORTER] },
            outcome: { ok: true, changed: true },
          });
        });

        it('keeps it also with a new registration', () => {
          expect(
            withAircraftUpdated(deepFreeze({ aircrafts: [PORTER] }), 'HBFKA', { ...PORTER, immatriculation: 'HBFKB' }),
          ).toEqual({
            value: { aircrafts: [{ ...PORTER, immatriculation: 'HBFKB' }] },
            outcome: { ok: true, changed: true },
          });
        });

        it.each([
          ['another type above 20 characters', PORTER, 'Pilatus PC-6/B2-H4 Turbo'],
          ['a short type', C172, 'Pilatus PC-6/B2-H4 Porter'],
          ['no type', { immatriculation: 'HBFKA' }, 'Pilatus PC-6/B2-H4 Porter'],
        ])('refuses it in place of %s, with the stored value unchanged', (_, replaced, aircraftType) => {
          const stored = deepFreeze({ firstname: 'Anna', aircrafts: [replaced, DG800] });
          expect(
            withAircraftUpdated(stored, replaced.immatriculation, { immatriculation: replaced.immatriculation, aircraftType }),
          ).toEqual({ value: stored, outcome: TOO_LONG });
        });

        it('compares with the replaced aircraft, not with another one', () => {
          const stored = deepFreeze({ aircrafts: [PORTER, C172] });
          expect(withAircraftUpdated(stored, 'HBKOF', { ...C172, aircraftType: PORTER.aircraftType })).toEqual({
            value: stored,
            outcome: TOO_LONG,
          });
        });

        it('takes a type of 20 characters whatever the replaced aircraft has', () => {
          expect(
            withAircraftUpdated(deepFreeze({ aircrafts: [C172] }), 'HBKOF', { ...C172, aircraftType: 'T'.repeat(20) })
              .outcome,
          ).toEqual({ ok: true, changed: true });
        });
      });

      it('replaces in a list with gaps', () => {
        expect(
          withAircraftUpdated(deepFreeze(JSON.parse(JSON.stringify(GAPS))), 'HBSGW', { immatriculation: 'HBAAA' }),
        ).toEqual({
          value: { firstname: 'Anna', aircrafts: [{ immatriculation: 'HBAAA' }, C172] },
          outcome: { ok: true, changed: true },
        });
      });
    });

    describe('withAircraftRemoved', () => {
      it('removes the aircraft and keeps the order of the others', () => {
        expect(withAircraftRemoved(deepFreeze({ aircrafts: [DG800, PA28, C172] }), 'HBPAA')).toEqual({
          value: { aircrafts: [DG800, C172] },
          outcome: { ok: true, changed: true },
        });
        expect(withAircraftRemoved(deepFreeze(JSON.parse(JSON.stringify(FULL))), 'HBKOF')).toEqual({
          value: { ...FULL, aircrafts: [DG800] },
          outcome: { ok: true, changed: true },
        });
      });

      it('removes only the first of two aircraft with the same registration', () => {
        const first = { immatriculation: 'HBKOF', aircraftType: 'A' };
        const second = { immatriculation: 'HBKOF', aircraftType: 'B' };
        const once = withAircraftRemoved(deepFreeze({ aircrafts: [first, DG800, second] }), 'HBKOF');
        expect(once).toEqual({ value: { aircrafts: [DG800, second] }, outcome: { ok: true, changed: true } });
        expect(withAircraftRemoved(deepFreeze(once.value), 'HBKOF')).toEqual({
          value: { aircrafts: [DG800] },
          outcome: { ok: true, changed: true },
        });
      });

      it('changes nothing for a registration that is not listed', () => {
        expect(withAircraftRemoved(deepFreeze(JSON.parse(JSON.stringify(FULL))), 'HBXXX')).toEqual({
          value: FULL,
          outcome: { ok: true, changed: false },
        });
        expect(withAircraftRemoved(deepFreeze({ ...FULL }), 'hbkof').outcome).toEqual({ ok: true, changed: false });
        expect(withAircraftRemoved(null, 'HBKOF')).toEqual({ value: null, outcome: { ok: true, changed: false } });
      });

      it('removes aircrafts with the last aircraft', () => {
        expect(withAircraftRemoved(deepFreeze({ firstname: 'Anna', aircrafts: [C172] }), 'HBKOF')).toEqual({
          value: { firstname: 'Anna' },
          outcome: { ok: true, changed: true },
        });
      });

      it('answers null when the profile is left empty', () => {
        expect(withAircraftRemoved(deepFreeze({ aircrafts: [C172] }), 'HBKOF')).toEqual({
          value: null,
          outcome: { ok: true, changed: true },
        });
        expect(withAircraftRemoved(deepFreeze({ ...C172 }), 'HBKOF')).toEqual({
          value: null,
          outcome: { ok: true, changed: true },
        });
      });

      it('removes from the single-aircraft shape', () => {
        expect(withAircraftRemoved(deepFreeze({ ...LEGACY }), 'HBKOF')).toEqual({
          value: { firstname: 'Anna' },
          outcome: { ok: true, changed: true },
        });
      });

      it('migrates the single-aircraft shape also when nothing matches', () => {
        expect(withAircraftRemoved(deepFreeze({ ...LEGACY }), 'HBXXX')).toEqual({
          value: { firstname: 'Anna', aircrafts: [C172] },
          outcome: { ok: true, changed: false },
        });
      });

      it('removes from a list with gaps', () => {
        expect(withAircraftRemoved(deepFreeze(JSON.parse(JSON.stringify(GAPS))), 'HBSGW')).toEqual({
          value: { firstname: 'Anna', aircrafts: [C172] },
          outcome: { ok: true, changed: true },
        });
      });
    });

    describe('withPrivacyPolicyAccepted', () => {
      const NOW = Date.UTC(2026, 11, 16, 9, 30);
      const ISO = '2026-12-16T09:30:00.000Z';

      it('records the acceptance', () => {
        expect(withPrivacyPolicyAccepted(null, NOW)).toEqual({
          value: { privacyPolicyAcceptedAt: ISO },
          outcome: { ok: true, recorded: true },
        });
        expect(withPrivacyPolicyAccepted(deepFreeze({ ...LEGACY }), NOW)).toEqual({
          value: { ...LEGACY, privacyPolicyAcceptedAt: ISO },
          outcome: { ok: true, recorded: true },
        });
      });

      it('keeps an acceptance that is recorded already', () => {
        expect(withPrivacyPolicyAccepted(deepFreeze(JSON.parse(JSON.stringify(FULL))), NOW)).toEqual({
          value: FULL,
          outcome: { ok: true, recorded: false },
        });
      });

      it('replaces a stored value that is no string', () => {
        expect(withPrivacyPolicyAccepted(deepFreeze({ firstname: 'Max', privacyPolicyAcceptedAt: 1 }), NOW)).toEqual({
          value: { firstname: 'Max', privacyPolicyAcceptedAt: ISO },
          outcome: { ok: true, recorded: true },
        });
      });
    });
  });
});
