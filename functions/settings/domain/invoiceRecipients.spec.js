/** @jest-environment node */
'use strict';

const {
  MAX_RECIPIENTS,
  MAX_EMAILS_PER_RECIPIENT,
  recipientNameOf,
  recipientEmailOf,
  recipientsFromStore,
  withRecipient,
  withoutRecipient,
  withRecipientEmail,
  withoutRecipientEmail,
} = require('./invoiceRecipients');

describe('functions', () => {
  describe('settings/domain/invoiceRecipients', () => {
    it('takes a trimmed name of at most 200 characters', () => {
      expect(recipientNameOf(' Motorfluggruppe ')).toEqual({ name: 'Motorfluggruppe' });
      expect(recipientNameOf('a'.repeat(200))).toEqual({ name: 'a'.repeat(200) });
    });

    it.each([[''], ['  '], ['a'.repeat(201)], ['a\nb'], [null], [42]])('refuses the name %p', value => {
      expect(recipientNameOf(value)).toEqual({ validationErrors: [{ field: 'name', reason: 'invalid' }] });
    });

    it('normalizes an address', () => {
      expect(recipientEmailOf(' Kasse@Example.CH')).toEqual({ email: 'kasse@example.ch' });
      expect(recipientEmailOf('kasse')).toEqual({ validationErrors: [{ field: 'email', reason: 'invalid' }] });
    });

    it('reads the stored list, without entries of another shape', () => {
      expect(recipientsFromStore([
        { name: 'A', emails: ['a@x.ch', 'a@x.ch', 7] },
        { name: 'B' },
        { name: 'A' },
        { emails: ['x@x.ch'] },
        'C',
      ])).toEqual([
        { name: 'A', emails: ['a@x.ch'] },
        { name: 'B', emails: [] },
      ]);
      expect(recipientsFromStore({ 1: { name: 'A', emails: { 0: 'a@x.ch' } } })).toEqual([
        { name: 'A', emails: ['a@x.ch'] },
      ]);
      expect(recipientsFromStore(null)).toEqual([]);
    });

    it('adds a recipient once, stored without an empty address list', () => {
      expect(withRecipient([{ name: 'A', emails: ['a@x.ch'] }], 'B')).toEqual([
        { name: 'A', emails: ['a@x.ch'] },
        { name: 'B' },
      ]);
      expect(withRecipient([{ name: 'A' }], 'A')).toEqual([{ name: 'A' }]);
      expect(withRecipient(null, 'A')).toEqual([{ name: 'A' }]);
    });

    it('leaves a full list as it is', () => {
      const full = Array.from({ length: MAX_RECIPIENTS }, (_, i) => ({ name: `R${i}` }));
      expect(withRecipient(full, 'New')).toEqual(full);
    });

    it('removes a recipient', () => {
      expect(withoutRecipient([{ name: 'A' }, { name: 'B' }], 'A')).toEqual([{ name: 'B' }]);
    });

    it('adds an address to a recipient once, also against one stored in capitals', () => {
      expect(withRecipientEmail([{ name: 'A' }, { name: 'B' }], 'A', 'a@x.ch')).toEqual([
        { name: 'A', emails: ['a@x.ch'] },
        { name: 'B' },
      ]);
      expect(withRecipientEmail([{ name: 'A', emails: ['A@x.ch'] }], 'A', 'a@x.ch')).toEqual([
        { name: 'A', emails: ['A@x.ch'] },
      ]);
    });

    it('adds no address to a missing recipient or beyond the limit', () => {
      expect(withRecipientEmail([{ name: 'A' }], 'B', 'b@x.ch')).toEqual([{ name: 'A' }]);
      const emails = Array.from({ length: MAX_EMAILS_PER_RECIPIENT }, (_, i) => `p${i}@x.ch`);
      expect(withRecipientEmail([{ name: 'A', emails }], 'A', 'new@x.ch')).toEqual([{ name: 'A', emails }]);
    });

    it('removes an address, also one stored in capitals', () => {
      expect(withoutRecipientEmail([{ name: 'A', emails: ['A@x.ch', 'b@x.ch'] }], 'A', 'a@x.ch')).toEqual([
        { name: 'A', emails: ['b@x.ch'] },
      ]);
      expect(withoutRecipientEmail([{ name: 'A', emails: ['a@x.ch'] }], 'A', 'a@x.ch')).toEqual([{ name: 'A' }]);
    });
  });
});
