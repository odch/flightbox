// Parity: the pilot app takes over the same aircraft of a profile as the web
// app shows (functions/pilotApp/domain/profileView.js against
// src/modules/profile/migration.ts), for each shape a profile is stored in.
const { profileView } = require('../../../functions/pilotApp/domain/profileView');
const { migrateProfile } = require('./migration');

const C172 = { immatriculation: 'HBKOF', aircraftType: 'C172', mtow: 1043, aircraftCategory: 'Flugzeug' };
const DG800 = { immatriculation: 'HBSGW', aircraftType: 'DG-800', mtow: 525, aircraftCategory: 'Motorsegler' };

const PROFILES = [
  ['a list of aircraft', { firstname: 'Anna', aircrafts: [C172, DG800] }],
  ['a list with a gap (stored as an object)', { aircrafts: { 0: C172, 3: DG800 } }],
  ['the single-aircraft shape', { firstname: 'Anna', ...C172 }],
  ['the single-aircraft shape without a type', { immatriculation: 'HBKOF', mtow: 1043 }],
  ['both shapes (the list counts)', { ...C172, aircrafts: [DG800] }],
  ['no aircraft', { firstname: 'Anna', memberNr: '4711' }],
];

// What the web app shows of an aircraft, with the pilot app's rules: no
// aircraft without an immatriculation, empty values as null.
const shown = aircrafts => aircrafts
  .filter(aircraft => typeof aircraft.immatriculation === 'string' && aircraft.immatriculation !== '')
  .map(aircraft => ({
    immatriculation: aircraft.immatriculation,
    aircraftType: aircraft.aircraftType || null,
    aircraftCategory: aircraft.aircraftCategory || null,
    mtow: typeof aircraft.mtow === 'number' ? aircraft.mtow : null,
  }));

describe('profile: the pilot app takes over what the web app shows', () => {
  it.each(PROFILES)('%s', (_, stored) => {
    const { profile } = migrateProfile(stored);

    expect(profileView(stored).aircrafts).toEqual(shown(profile.aircrafts));
  });
});
