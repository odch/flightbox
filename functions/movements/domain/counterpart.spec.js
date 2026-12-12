'use strict';

const {
  MAX_RANGE_MS,
  MAX_AGE_MS,
  normalizeRegistration,
  normalizeLocation,
  registrationOf,
  icaoCodeOf,
  counterpartWindowErrors,
  isCounterpart,
} = require('./counterpart');

const FROM = Date.parse('2026-11-20T08:00:00.000Z');
const TO = Date.parse('2026-11-20T12:00:00.000Z');
const CRITERIA = Object.freeze({ immatriculation: 'HBKLA', location: 'LSZH', fromMs: FROM, toMs: TO });

// An arrival here from LSZH, recorded by staff (no pilot login).
const ARRIVAL = Object.freeze({
  dateTime: '2026-11-20T10:15:00.000Z',
  negativeTimestamp: -Date.parse('2026-11-20T10:15:00.000Z'),
  immatriculation: 'HBKLA',
  location: 'LSZH',
  arrivalRoute: 'N',
  firstname: 'Hans',
  lastname: 'Muster',
  email: 'hans@example.com',
  createdBy: 'flugleiter@example.com',
});

describe('functions', () => {
  describe('movements/domain/counterpart', () => {
    describe('normalizeRegistration', () => {
      it.each([
        ['HBKLA', 'HBKLA'],
        ['HB-KLA', 'HBKLA'],
        ['hb kla', 'HBKLA'],
        [' hb-kla ', 'HBKLA'],
        ['D-EABC', 'DEABC'],
        ['--', ''],
        [undefined, ''],
        [42, ''],
      ])('normalises %p to %p', (value, expected) => {
        expect(normalizeRegistration(value)).toBe(expected);
      });
    });

    describe('normalizeLocation', () => {
      it.each([
        ['LSZH', 'LSZH'],
        [' lszh ', 'LSZH'],
        ['Wiese bei Chur', 'WIESE BEI CHUR'],
        [null, ''],
        [{}, ''],
      ])('normalises %p to %p', (value, expected) => {
        expect(normalizeLocation(value)).toBe(expected);
      });
    });

    describe('registrationOf', () => {
      it('gives the normalised registration of a request', () => {
        expect(registrationOf('hb-kla')).toBe('HBKLA');
        expect(registrationOf('ABCDEFGHIJKLMNOPQRST')).toBe('ABCDEFGHIJKLMNOPQRST');
      });

      it.each([
        ['an empty string', ''],
        ['only separators', ' - '],
        ['more than 20 characters', 'ABCDEFGHIJKLMNOPQRSTU'],
        ['an overlong input', `HB${'-'.repeat(40)}KLA`],
        ['no string', ['HBKLA']],
        ['nothing', undefined],
      ])('is null for %s', (_, value) => {
        expect(registrationOf(value)).toBeNull();
      });
    });

    describe('icaoCodeOf', () => {
      it('gives four letters in any case, upper-cased', () => {
        expect(icaoCodeOf('LSZH')).toBe('LSZH');
        expect(icaoCodeOf('lszh')).toBe('LSZH');
        expect(icaoCodeOf(' lsGK ')).toBe('LSGK');
      });

      it.each(['LSZ', 'LSZHX', 'LS1H', 'LS H', 'LSZÜ', 'Wiese', '', undefined, ['LSZH']])('is null for %p', value => {
        expect(icaoCodeOf(value)).toBeNull();
      });
    });

    describe('counterpartWindowErrors', () => {
      const NOW = Date.parse('2026-12-12T12:00:00.000Z');

      it('accepts up to 24 hours, starting at most 32 days ago', () => {
        expect(counterpartWindowErrors({ fromMs: FROM, toMs: FROM, nowMs: NOW })).toEqual([]);
        expect(counterpartWindowErrors({ fromMs: NOW - MAX_AGE_MS, toMs: NOW - MAX_AGE_MS + MAX_RANGE_MS, nowMs: NOW }))
          .toEqual([]);
      });

      it('names each broken rule', () => {
        expect(counterpartWindowErrors({ fromMs: TO, toMs: FROM, nowMs: NOW }))
          .toEqual([{ field: 'to', reason: 'before-from' }]);
        expect(counterpartWindowErrors({ fromMs: FROM, toMs: FROM + MAX_RANGE_MS + 1, nowMs: NOW }))
          .toEqual([{ field: 'to', reason: 'range-too-long' }]);
        expect(counterpartWindowErrors({ fromMs: NOW - MAX_AGE_MS - 1, toMs: NOW, nowMs: NOW }))
          .toEqual([{ field: 'to', reason: 'range-too-long' }, { field: 'from', reason: 'too-old' }]);
      });
    });

    describe('isCounterpart', () => {
      it('matches a movement of the period, registration and location, whoever recorded it', () => {
        expect(isCounterpart(ARRIVAL, CRITERIA)).toBe(true);
      });

      it('compares the stored registration and location normalised', () => {
        expect(isCounterpart({ ...ARRIVAL, immatriculation: 'HB-KLA', location: ' lszh ' }, CRITERIA)).toBe(true);
      });

      it('includes both ends of the period', () => {
        expect(isCounterpart({ ...ARRIVAL, dateTime: '2026-11-20T08:00:00.000Z' }, CRITERIA)).toBe(true);
        expect(isCounterpart({ ...ARRIVAL, dateTime: '2026-11-20T12:00:00.000Z' }, CRITERIA)).toBe(true);
      });

      it.each([
        ['just before the period', { dateTime: '2026-11-20T07:59:59.999Z' }],
        ['just after the period', { dateTime: '2026-11-20T12:00:00.001Z' }],
        ['another registration', { immatriculation: 'HBKLB' }],
        ['another location', { location: 'LSZB' }],
        ['a free-text location', { location: 'Wiese bei Chur' }],
        ['an ICAO code within free text', { location: 'LSZH Zürich' }],
        ['no registration', { immatriculation: undefined }],
        ['no location', { location: undefined }],
        ['no dateTime', { dateTime: undefined }],
        ['a dateTime in another format', { dateTime: '2026-11-20T10:15:00Z' }],
        ['a dateTime that is no string', { dateTime: Date.parse('2026-11-20T10:15:00.000Z') }],
      ])('does not match a movement with %s', (_, change) => {
        expect(isCounterpart({ ...ARRIVAL, ...change }, CRITERIA)).toBe(false);
      });

      it('never matches what is no movement', () => {
        [null, undefined, 'HBKLA', 42, [ARRIVAL]].forEach(value => {
          expect(isCounterpart(value, CRITERIA)).toBe(false);
        });
      });

      it('never matches an anonymised movement: the job removes the registration, location and time stay', () => {
        // What anonymizeMovements.js leaves of the arrival.
        const anonymised = {
          dateTime: ARRIVAL.dateTime,
          negativeTimestamp: ARRIVAL.negativeTimestamp,
          location: ARRIVAL.location,
          arrivalRoute: ARRIVAL.arrivalRoute,
          anonymized: true,
        };

        expect(isCounterpart(anonymised, CRITERIA)).toBe(false);
      });

      it('matches nothing for criteria without registration or ICAO code', () => {
        const anonymised = { dateTime: ARRIVAL.dateTime, location: 'LSZH', anonymized: true };

        expect(isCounterpart(anonymised, { ...CRITERIA, immatriculation: '' })).toBe(false);
        expect(isCounterpart({ ...ARRIVAL, location: undefined }, { ...CRITERIA, location: '' })).toBe(false);
      });
    });
  });
});
