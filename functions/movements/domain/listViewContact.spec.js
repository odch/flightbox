/** @jest-environment node */
'use strict';

const { toListView } = require('./listView');

// Contact data that is no string cannot be masked: where the project masks
// it, such a value is left out instead of being shown or failing the list.
describe('functions', () => {
  describe('movements/domain/listView (contact data that is no string)', () => {
    const MASKING = { maskContactInformation: true, memberManagement: false, sharedAccess: true };
    const PLAIN = { maskContactInformation: false, memberManagement: false, sharedAccess: true };
    const movement = { dateTime: '2026-12-17T10:20:00.000Z', email: 42, phone: ['0790000000'] };

    it('leaves the e-mail address and phone out where they are masked', () => {
      expect(toListView('departure', 'k1', movement, MASKING)).toEqual({
        type: 'departure',
        key: 'k1',
        dateTime: '2026-12-17T10:20:00.000Z',
      });
    });

    it('keeps them as stored where they are not masked', () => {
      expect(toListView('departure', 'k1', movement, PLAIN)).toEqual({
        type: 'departure',
        key: 'k1',
        dateTime: '2026-12-17T10:20:00.000Z',
        email: 42,
        phone: ['0790000000'],
      });
    });
  });
});
