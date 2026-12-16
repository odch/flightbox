/** @jest-environment node */
'use strict';

const {
  MAX_SELF_DECLARATION_EMAILS,
  selfDeclarationEmailOf,
  emailsFromStore,
  withEmail,
  withoutEmail,
} = require('./selfDeclarationEmails');

const INVALID = { validationErrors: [{ field: 'email', reason: 'invalid' }] };

describe('functions', () => {
  describe('settings/domain/selfDeclarationEmails', () => {
    it('normalizes an address', () => {
      expect(selfDeclarationEmailOf(' Zoll@Example.CH ')).toEqual({ email: 'zoll@example.ch' });
    });

    it.each([[''], ['zoll'], ['zoll@example'], ['a b@example.ch'], [null], [42],
      [`${'a'.repeat(250)}@x.ch`]])('refuses %p', value => {
      expect(selfDeclarationEmailOf(value)).toEqual(INVALID);
    });

    it('reads a stored list, a sparse one and entries of an earlier version', () => {
      expect(emailsFromStore(['a@x.ch', 'B@x.ch', 'a@x.ch'])).toEqual(['a@x.ch', 'b@x.ch']);
      expect(emailsFromStore({ 0: 'a@x.ch', 2: 'b@x.ch' })).toEqual(['a@x.ch', 'b@x.ch']);
      expect(emailsFromStore([{ email: 'a@x.ch', registrations: ['HBKOF'] }, 42, ''])).toEqual(['a@x.ch']);
      expect(emailsFromStore(null)).toEqual([]);
    });

    it('adds an address once', () => {
      expect(withEmail(['a@x.ch'], 'b@x.ch')).toEqual(['a@x.ch', 'b@x.ch']);
      expect(withEmail(['a@x.ch'], 'a@x.ch')).toEqual(['a@x.ch']);
      expect(withEmail(null, 'a@x.ch')).toEqual(['a@x.ch']);
    });

    it('leaves a full list as it is', () => {
      const full = Array.from({ length: MAX_SELF_DECLARATION_EMAILS }, (_, i) => `p${i}@x.ch`);
      expect(withEmail(full, 'new@x.ch')).toEqual(full);
    });

    it('removes an address', () => {
      expect(withoutEmail(['a@x.ch', 'b@x.ch'], 'a@x.ch')).toEqual(['b@x.ch']);
      expect(withoutEmail(null, 'a@x.ch')).toEqual([]);
    });
  });
});
