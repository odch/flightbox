/** @jest-environment node */
'use strict';

const {
  UsageError,
  localDateOf,
  isValidDate,
  endOfLocalDayMs,
  defaultDates,
  parseDateArg,
} = require('./dates');

const ms = iso => Date.parse(iso);
const iso = value => new Date(value).toISOString();

describe('tasks', () => {
  describe('movementDetection/dates', () => {
    describe('localDateOf', () => {
      it('converts epoch seconds to the Zurich date', () => {
        expect(localDateOf(ms('2026-07-14T21:59:59Z') / 1000)).toBe('2026-07-14');
        expect(localDateOf(ms('2026-07-14T22:00:00Z') / 1000)).toBe('2026-07-15');
        expect(localDateOf(ms('2026-01-14T22:30:00Z') / 1000)).toBe('2026-01-14');
        expect(localDateOf(ms('2026-01-14T23:00:00Z') / 1000)).toBe('2026-01-15');
      });
    });

    describe('isValidDate', () => {
      it.each([
        ['2026-07-14', true],
        ['2024-02-29', true],
        ['2026-02-30', false],
        ['2026-02-29', false],
        ['2026-13-01', false],
        ['2026-7-14', false],
        ['20260714', false],
        ['2026-07-14T00:00', false],
        [undefined, false],
      ])('%p -> %p', (value, valid) => {
        expect(isValidDate(value)).toBe(valid);
      });
    });

    describe('endOfLocalDayMs', () => {
      it.each([
        ['2026-07-14', '2026-07-14T21:59:59.999Z'],
        ['2026-01-14', '2026-01-14T22:59:59.999Z'],
        ['2026-03-29', '2026-03-29T21:59:59.999Z'],
        ['2026-03-28', '2026-03-28T22:59:59.999Z'],
        ['2026-10-25', '2026-10-25T22:59:59.999Z'],
        ['2026-10-24', '2026-10-24T21:59:59.999Z'],
      ])('ends %s at %s', (date, end) => {
        expect(iso(endOfLocalDayMs(date))).toBe(end);
      });
    });

    describe('defaultDates', () => {
      it('uses the previous UTC day for ADS-B', () => {
        expect(defaultDates('adsb', ms('2026-07-15T00:30:00Z'))).toEqual(['2026-07-14']);
        expect(defaultDates('adsb', ms('2026-07-15T23:30:00Z'))).toEqual(['2026-07-14']);
        expect(defaultDates('adsb', ms('2026-07-15T05:37:00Z'))).toEqual(['2026-07-14']);
      });

      it.each([
        ['2026-07-14T21:07:00Z', ['2026-07-13', '2026-07-14']],
        // 00:30 in Zurich: the local day changed before the UTC day
        ['2026-07-14T22:30:00Z', ['2026-07-14', '2026-07-15']],
        ['2026-07-15T13:41:00Z', ['2026-07-14', '2026-07-15']],
        ['2026-01-14T22:59:59Z', ['2026-01-13', '2026-01-14']],
        ['2026-01-14T23:00:00Z', ['2026-01-14', '2026-01-15']],
      ])('uses yesterday and today (Zurich) for OGN at %s', (now, dates) => {
        expect(defaultDates('ogn', ms(now), 24)).toEqual(dates);
      });

      it('leaves out an OGN yesterday that ended longer ago than maxAgeH', () => {
        // 2026-07-13 ended at 21:59:59.999Z; 12 h later it is too old
        expect(defaultDates('ogn', ms('2026-07-14T10:00:00Z'), 12)).toEqual(['2026-07-14']);
        expect(defaultDates('ogn', ms('2026-07-14T09:59:00Z'), 12)).toEqual(['2026-07-13', '2026-07-14']);
      });

      it('rejects an unknown source', () => {
        expect(() => defaultDates('radar', 0)).toThrow(UsageError);
      });
    });

    describe('parseDateArg', () => {
      const now = ms('2026-07-15T05:37:00Z');
      const adsb = arg => parseDateArg(arg, { source: 'adsb', now });

      it('defaults when no date is given', () => {
        expect(adsb(undefined)).toEqual(['2026-07-14']);
        expect(adsb('')).toEqual(['2026-07-14']);
        expect(parseDateArg(undefined, { source: 'ogn', now: ms('2026-07-14T21:07:00Z'), maxAgeH: 24 }))
          .toEqual(['2026-07-13', '2026-07-14']);
      });

      it('accepts a list of up to 5 ADS-B days, sorted and without repeats', () => {
        expect(adsb('2026-07-14,2026-07-12')).toEqual(['2026-07-12', '2026-07-14']);
        expect(adsb('2026-07-12,2026-07-12,2026-07-13')).toEqual(['2026-07-12', '2026-07-13']);
        expect(() => adsb('2026-07-01,2026-07-02,2026-07-03,2026-07-04,2026-07-05,2026-07-06')).toThrow(/at most 5 days/);
        expect(() => adsb('2026-07-01,')).toThrow(/invalid date/);
        expect(() => adsb('2026-07-01,2026-02-30')).toThrow(/invalid date/);
      });

      it('accepts ADS-B dates and ranges of up to 5 days', () => {
        expect(adsb('2026-07-01')).toEqual(['2026-07-01']);
        expect(adsb('2026-06-29..2026-07-03')).toEqual(['2026-06-29', '2026-06-30', '2026-07-01', '2026-07-02', '2026-07-03']);
        expect(adsb('2026-07-01..2026-07-01')).toEqual(['2026-07-01']);
      });

      it('rejects longer, reversed and malformed ADS-B ranges', () => {
        expect(() => adsb('2026-06-29..2026-07-04')).toThrow(/at most 5 days/);
        expect(() => adsb('2026-07-03..2026-07-01')).toThrow(UsageError);
        expect(() => adsb('2026-07-01..')).toThrow(UsageError);
        expect(() => adsb('2026-07-01..2026-07-02..2026-07-03')).toThrow(UsageError);
        expect(() => adsb('2026-02-30')).toThrow(/invalid date/);
      });

      describe('ogn', () => {
        const ogn = (arg, at) => parseDateArg(arg, { source: 'ogn', now: ms(at), maxAgeH: 24 });

        it('accepts today and yesterday while it is less than 24 h old', () => {
          expect(ogn('2026-07-14', '2026-07-14T21:07:00Z')).toEqual(['2026-07-14']);
          expect(ogn('2026-07-14', '2026-07-15T01:00:00Z')).toEqual(['2026-07-14']);
          expect(ogn('2026-07-14', '2026-07-15T21:59:59Z')).toEqual(['2026-07-14']);
        });

        it('rejects a day that ended more than 24 h ago', () => {
          expect(() => ogn('2026-07-14', '2026-07-15T22:00:01Z')).toThrow('OGN data older than 24 h cannot be fetched');
          expect(() => ogn('2026-07-10', '2026-07-14T21:07:00Z')).toThrow(UsageError);
        });

        it('rejects ranges, future and invalid dates', () => {
          expect(() => ogn('2026-07-13..2026-07-14', '2026-07-14T21:07:00Z')).toThrow(/single date/);
          expect(() => ogn('2026-07-13,2026-07-14', '2026-07-14T21:07:00Z')).toThrow(/invalid date/);
          expect(() => ogn('2026-07-15', '2026-07-14T21:07:00Z')).toThrow(/future/);
          expect(() => ogn('2026-02-30', '2026-07-14T21:07:00Z')).toThrow(/invalid date/);
        });
      });
    });
  });
});
