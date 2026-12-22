/** @jest-environment node */
'use strict';

const { toPilotHints, RECENT_LIMIT, MAX_PILOT_HINTS } = require('./pilotHints');

// Synthetic persons only.
describe('functions', () => {
  describe('movementDetections/domain/pilotHints', () => {
    it('reads the newest ten movements per type and gives at most three persons', () => {
      expect(RECENT_LIMIT).toBe(10);
      expect(MAX_PILOT_HINTS).toBe(3);
    });

    it('merges, sorts newest first, deduplicates and keeps at most three', () => {
      const hints = toPilotHints([
        { dateTime: '2026-07-01T08:00:00.000Z', firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch', phone: '+41000000000' },
        { dateTime: '2026-07-10T08:00:00.000Z', firstname: 'Erika', lastname: 'Muster', email: 'PILOT@example.ch', phone: '+41000000000' },
        { dateTime: '2026-07-05T08:00:00.000Z', firstname: 'Max', lastname: 'Beispiel' },
        { dateTime: '2026-07-04T08:00:00.000Z', firstname: 'Max', lastname: 'Beispiel' },
        { dateTime: '2026-07-03T08:00:00.000Z', firstname: 'Hans', lastname: 'Test', email: 'hans@example.ch' },
        { dateTime: '2026-07-02T08:00:00.000Z', firstname: 'Lea', lastname: 'Probe', email: 'lea@example.ch' },
        { dateTime: '2026-07-09T08:00:00.000Z' },
      ]);
      expect(hints).toEqual([
        { firstname: 'Erika', lastname: 'Muster', email: 'PILOT@example.ch', lastDate: '2026-07-10' },
        { firstname: 'Max', lastname: 'Beispiel', lastDate: '2026-07-05' },
        { firstname: 'Hans', lastname: 'Test', email: 'hans@example.ch', lastDate: '2026-07-03' },
      ]);
      expect(JSON.stringify(hints)).not.toContain('phone');
      expect(JSON.stringify(hints)).not.toContain('+41');
    });

    it('uses the local date', () => {
      expect(toPilotHints([{ dateTime: '2026-07-01T22:30:00.000Z', email: 'pilot@example.ch' }]))
        .toEqual([{ email: 'pilot@example.ch', lastDate: '2026-07-02' }]);
      // Winter time: UTC+1
      expect(toPilotHints([{ dateTime: '2026-01-01T22:59:59.999Z', email: 'pilot@example.ch' }]))
        .toEqual([{ email: 'pilot@example.ch', lastDate: '2026-01-01' }]);
    });

    it('gives nothing but names, e-mail and the last date', () => {
      const hints = toPilotHints([{
        dateTime: '2026-07-01T08:00:00.000Z', firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch',
        phone: '+41790000000', memberNr: '42', remarks: 'Bemerkung', immatriculation: 'HBXYZ', createdBy: 'pilot-uid',
      }]);
      expect(hints).toEqual([{ firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch', lastDate: '2026-07-01' }]);
    });

    it('skips anonymized movements', () => {
      expect(toPilotHints([
        { dateTime: '2026-07-10T08:00:00.000Z', anonymized: true, firstname: 'Alt', lastname: 'Pilot' },
        { dateTime: '2026-07-01T08:00:00.000Z', firstname: 'Erika', lastname: 'Muster' },
      ])).toEqual([{ firstname: 'Erika', lastname: 'Muster', lastDate: '2026-07-01' }]);
    });

    it.each([
      ['a date only', '2026-07-01'],
      ['no time zone', '2026-07-01T08:00:00'],
      ['a number', 1782892800000],
      ['an impossible date', '2026-02-30T08:00:00.000Z'],
      ['missing', undefined],
    ])('skips a movement whose dateTime is %s', (label, dateTime) => {
      expect(toPilotHints([
        { dateTime, firstname: 'Ohne', lastname: 'Zeit', email: 'x@example.ch' },
        { dateTime: '2026-07-01T08:00:00.000Z', firstname: 'Erika', lastname: 'Muster' },
      ])).toEqual([{ firstname: 'Erika', lastname: 'Muster', lastDate: '2026-07-01' }]);
    });

    it('skips values that are no movements', () => {
      expect(toPilotHints([null, 'x', 3, [], { dateTime: '2026-07-01T08:00:00.000Z', email: 'a@example.ch' }]))
        .toEqual([{ email: 'a@example.ch', lastDate: '2026-07-01' }]);
    });

    it('trims names and e-mail and leaves empty values out', () => {
      expect(toPilotHints([
        { dateTime: '2026-07-02T08:00:00.000Z', firstname: '  Erika ', lastname: ' ', email: ' Pilot@Example.ch ' },
      ])).toEqual([{ firstname: 'Erika', email: 'Pilot@Example.ch', lastDate: '2026-07-02' }]);
    });

    it('tells persons without e-mail apart by their names, in any case', () => {
      expect(toPilotHints([
        { dateTime: '2026-07-03T08:00:00.000Z', firstname: 'Max', lastname: 'Beispiel' },
        { dateTime: '2026-07-02T08:00:00.000Z', firstname: ' MAX', lastname: 'beispiel ' },
        { dateTime: '2026-07-01T08:00:00.000Z', firstname: 'Max', lastname: 'Anders' },
      ])).toEqual([
        { firstname: 'Max', lastname: 'Beispiel', lastDate: '2026-07-03' },
        { firstname: 'Max', lastname: 'Anders', lastDate: '2026-07-01' },
      ]);
    });

    it('skips movements without name and e-mail', () => {
      expect(toPilotHints([
        { dateTime: '2026-07-03T08:00:00.000Z', firstname: ' ', lastname: '', email: '  ' },
        { dateTime: '2026-07-02T08:00:00.000Z', firstname: 42, email: null },
      ])).toEqual([]);
    });

    it('keeps the given order for equal times (departures before arrivals)', () => {
      expect(toPilotHints([
        { dateTime: '2026-07-01T08:00:00.000Z', email: 'departure@example.ch' },
        { dateTime: '2026-07-01T08:00:00.000Z', email: 'arrival@example.ch' },
      ])).toEqual([
        { email: 'departure@example.ch', lastDate: '2026-07-01' },
        { email: 'arrival@example.ch', lastDate: '2026-07-01' },
      ]);
    });

    it('answers an empty list for no movements', () => {
      expect(toPilotHints([])).toEqual([]);
    });
  });
});
