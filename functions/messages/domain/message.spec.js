/** @jest-environment node */
'use strict';

const {
  LIMITS,
  messageOf,
  messageRecord,
  messageKeyOf,
  messagesFromStore,
} = require('./message');

const VALID = { name: 'Max Muster', email: 'max@example.com', phone: '079 123 45 67', message: 'Hallo' };

describe('functions', () => {
  describe('messages/domain/message', () => {
    describe('messageOf', () => {
      it('takes the four fields, trimmed, and ignores others', () => {
        expect(messageOf({
          name: ' Max Muster ',
          email: ' max@example.com',
          phone: '079 123 45 67 ',
          message: '  Hallo\r\nzusammen\r ',
          timestamp: 1,
          admin: true,
        })).toEqual({
          message: { name: 'Max Muster', email: 'max@example.com', phone: '079 123 45 67', message: 'Hallo\nzusammen' },
        });
      });

      it.each([[undefined], [null], [''], ['   ']])('leaves the phone %p out', phone => {
        expect(messageOf({ ...VALID, phone })).toEqual({
          message: { name: 'Max Muster', email: 'max@example.com', message: 'Hallo' },
        });
      });

      it('requires the name, the e-mail address and the text', () => {
        expect(messageOf({ name: ' ', email: null, phone: '' })).toEqual({
          validationErrors: [
            { field: 'name', reason: 'required' },
            { field: 'email', reason: 'required' },
            { field: 'message', reason: 'required' },
          ],
        });
      });

      it('refuses values that are no texts', () => {
        expect(messageOf({ name: 1, email: ['max@example.com'], phone: 791234567, message: { text: 'x' } })).toEqual({
          validationErrors: [
            { field: 'name', reason: 'not-a-string' },
            { field: 'email', reason: 'not-a-string' },
            { field: 'phone', reason: 'not-a-string' },
            { field: 'message', reason: 'not-a-string' },
          ],
        });
      });

      it('refuses texts above the limits and accepts them at the limits', () => {
        const at = {
          name: 'n'.repeat(LIMITS.name),
          email: `${'e'.repeat(LIMITS.email - '@example.com'.length)}@example.com`,
          phone: '1'.repeat(LIMITS.phone),
          message: 'm'.repeat(LIMITS.message),
        };
        expect(messageOf(at).message).toEqual(at);

        expect(messageOf({
          name: `${at.name}n`,
          email: `e${at.email}`,
          phone: `${at.phone}1`,
          message: `${at.message}m`,
        }).validationErrors).toEqual([
          { field: 'name', reason: 'too-long' },
          { field: 'email', reason: 'too-long' },
          { field: 'phone', reason: 'too-long' },
          { field: 'message', reason: 'too-long' },
        ]);
      });

      it.each([['max'], ['max@'], ['max@example'], ['max example@example.com'], ['<max>@example.com']])(
        'refuses the address %p',
        email => {
          expect(messageOf({ ...VALID, email }).validationErrors).toEqual([{ field: 'email', reason: 'invalid' }]);
        },
      );
    });

    it('stores the time also negated', () => {
      expect(messageRecord({ name: 'Max', email: 'max@example.com', message: 'Hallo' }, 1765000000000)).toEqual({
        name: 'Max',
        email: 'max@example.com',
        message: 'Hallo',
        timestamp: 1765000000000,
        negativeTimestamp: -1765000000000,
      });
    });

    describe('messageKeyOf', () => {
      it('takes keys of the database', () => {
        expect(messageKeyOf('-OGq7x_Ab-12')).toEqual({ key: '-OGq7x_Ab-12' });
      });

      it.each([[''], ['a/b'], ['a.b'], ['$a'], ['a'.repeat(65)], [undefined], [12]])('refuses %p', key => {
        expect(messageKeyOf(key)).toEqual({ validationErrors: [{ field: 'key', reason: 'invalid' }] });
      });
    });

    describe('messagesFromStore', () => {
      it('lists the messages newest first, with their fields', () => {
        expect(messagesFromStore({
          '-A1': { name: 'Alt', email: 'a@example.com', message: 'alt', timestamp: 1, negativeTimestamp: -1 },
          '-B2': { name: 'Neu', email: 'n@example.com', phone: '079', message: 'neu', timestamp: 2, negativeTimestamp: -2 },
        })).toEqual([
          { key: '-B2', name: 'Neu', email: 'n@example.com', phone: '079', message: 'neu', timestamp: 2 },
          { key: '-A1', name: 'Alt', email: 'a@example.com', message: 'alt', timestamp: 1 },
        ]);
      });

      it('leaves out fields of another type and skips entries that are no objects', () => {
        expect(messagesFromStore({
          '-A1': { name: 1, email: 'a@example.com', message: 'alt', timestamp: 'gestern' },
          '-B2': 'kaputt',
          '-C3': null,
          '-D4': ['x'],
        })).toEqual([{ key: '-A1', email: 'a@example.com', message: 'alt' }]);
      });

      it.each([[null], [undefined], ['x'], [[{ name: 'x' }]]])('answers no messages for %p', stored => {
        expect(messagesFromStore(stored)).toEqual([]);
      });
    });
  });
});
