/** @jest-environment node */
'use strict';

const lists = require('./changeSettingLists');
const { MAX_SELF_DECLARATION_EMAILS } = require('../domain/selfDeclarationEmails');
const { MAX_RECIPIENTS } = require('../domain/invoiceRecipients');
const { MAX_REGISTRATIONS } = require('../domain/aircraftLists');

// A store keeping its values in memory; a change first sees `staleFirst`
// (if given), as a transaction may, and then the stored value.
function memoryStore(values = {}, { staleFirst } = {}) {
  return {
    values,
    calls: [],
    async load(node) {
      return values[node] ?? null;
    },
    async change(node, change) {
      if (staleFirst !== undefined) {
        this.calls.push(change(staleFirst));
      }
      values[node] = change(values[node] ?? null);
      return values[node];
    },
  };
}

describe('functions', () => {
  describe('settings/application/changeSettingLists', () => {
    describe('customs self-declaration e-mails', () => {
      it('loads the list', async () => {
        const store = memoryStore({ customsSelfDeclarationEmails: ['A@x.ch'] });
        expect(await lists.loadSelfDeclarationEmails({ store })).toEqual({ ok: true, emails: ['a@x.ch'] });
      });

      it('adds an address to the stored list, not to a stale one', async () => {
        const store = memoryStore({ customsSelfDeclarationEmails: ['a@x.ch'] }, { staleFirst: null });

        expect(await lists.addSelfDeclarationEmail({ store, email: 'b@x.ch' })).toEqual({
          ok: true, emails: ['a@x.ch', 'b@x.ch'],
        });
        expect(store.values.customsSelfDeclarationEmails).toEqual(['a@x.ch', 'b@x.ch']);
      });

      it('refuses an address beyond the limit', async () => {
        const full = Array.from({ length: MAX_SELF_DECLARATION_EMAILS }, (_, i) => `p${i}@x.ch`);
        const store = memoryStore({ customsSelfDeclarationEmails: full });

        expect(await lists.addSelfDeclarationEmail({ store, email: 'new@x.ch' })).toEqual({
          ok: false, code: 'failed-precondition', reason: 'too-many-entries',
        });
      });

      it('removes an address, also a missing one', async () => {
        const store = memoryStore({ customsSelfDeclarationEmails: ['a@x.ch', 'b@x.ch'] });

        expect(await lists.removeSelfDeclarationEmail({ store, email: 'a@x.ch' })).toEqual({ ok: true, emails: ['b@x.ch'] });
        expect(await lists.removeSelfDeclarationEmail({ store, email: 'a@x.ch' })).toEqual({ ok: true, emails: ['b@x.ch'] });
      });
    });

    describe('invoice recipients', () => {
      it('loads the list', async () => {
        const store = memoryStore({ invoiceRecipients: [{ name: 'A', emails: ['a@x.ch'] }] });
        expect(await lists.loadInvoiceRecipients({ store })).toEqual({
          ok: true, recipients: [{ name: 'A', emails: ['a@x.ch'] }],
        });
      });

      it('adds a recipient to the stored list, not to a stale one', async () => {
        const store = memoryStore({ invoiceRecipients: [{ name: 'A' }] }, { staleFirst: null });

        expect(await lists.addInvoiceRecipient({ store, name: 'B' })).toEqual({
          ok: true, recipients: [{ name: 'A', emails: [] }, { name: 'B', emails: [] }],
        });
      });

      it('refuses a recipient beyond the limit', async () => {
        const full = Array.from({ length: MAX_RECIPIENTS }, (_, i) => ({ name: `R${i}` }));
        const store = memoryStore({ invoiceRecipients: full });

        expect(await lists.addInvoiceRecipient({ store, name: 'New' })).toEqual({
          ok: false, code: 'failed-precondition', reason: 'too-many-entries',
        });
      });

      it('removes a recipient', async () => {
        const store = memoryStore({ invoiceRecipients: [{ name: 'A' }, { name: 'B' }] });

        expect(await lists.removeInvoiceRecipient({ store, name: 'A' })).toEqual({
          ok: true, recipients: [{ name: 'B', emails: [] }],
        });
      });

      it('adds and removes an address of a recipient', async () => {
        const store = memoryStore({ invoiceRecipients: [{ name: 'A' }] });

        expect(await lists.addInvoiceRecipientEmail({ store, name: 'A', email: 'a@x.ch' })).toEqual({
          ok: true, recipients: [{ name: 'A', emails: ['a@x.ch'] }],
        });
        expect(await lists.removeInvoiceRecipientEmail({ store, name: 'A', email: 'a@x.ch' })).toEqual({
          ok: true, recipients: [{ name: 'A', emails: [] }],
        });
        expect(store.values.invoiceRecipients).toEqual([{ name: 'A' }]);
      });

      it('reports a missing recipient', async () => {
        const store = memoryStore({ invoiceRecipients: [{ name: 'A' }] });
        const notFound = { ok: false, code: 'not-found', reason: 'recipient-not-found' };

        expect(await lists.addInvoiceRecipientEmail({ store, name: 'B', email: 'b@x.ch' })).toEqual(notFound);
        expect(await lists.removeInvoiceRecipientEmail({ store, name: 'B', email: 'b@x.ch' })).toEqual(notFound);
      });

      it('refuses an address beyond the limit', async () => {
        const emails = Array.from({ length: 100 }, (_, i) => `p${i}@x.ch`);
        const store = memoryStore({ invoiceRecipients: [{ name: 'A', emails }] });

        expect(await lists.addInvoiceRecipientEmail({ store, name: 'A', email: 'new@x.ch' })).toEqual({
          ok: false, code: 'failed-precondition', reason: 'too-many-entries',
        });
      });
    });

    describe('aircraft lists', () => {
      it('loads the club and the home-base aircraft, sorted', async () => {
        const store = memoryStore({
          'aircrafts/club': { HBKOF: true, HBABC: true },
          'aircrafts/homeBase': { HBXYZ: true },
        });

        expect(await lists.loadAircraftList({ store, list: 'club' })).toEqual({
          ok: true, registrations: ['HBABC', 'HBKOF'],
        });
        expect(await lists.loadAircraftList({ store, list: 'homeBase' })).toEqual({
          ok: true, registrations: ['HBXYZ'],
        });
        expect(await lists.loadAircraftList({ store: memoryStore(), list: 'club' })).toEqual({
          ok: true, registrations: [],
        });
      });

      it('adds a registration to the stored list, not to a stale one', async () => {
        const store = memoryStore({ 'aircrafts/club': { HBABC: true } }, { staleFirst: null });

        expect(await lists.addAircraft({ store, list: 'club', registration: 'HBKOF' })).toEqual({
          ok: true, registrations: ['HBABC', 'HBKOF'],
        });
        expect(store.values['aircrafts/club']).toEqual({ HBABC: true, HBKOF: true });
      });

      it('refuses an addition to a full list', async () => {
        const full = Object.fromEntries(Array.from({ length: MAX_REGISTRATIONS }, (_, i) => [`HB${i}`, true]));
        const store = memoryStore({ 'aircrafts/homeBase': full });

        expect(await lists.addAircraft({ store, list: 'homeBase', registration: 'HBNEW' })).toEqual({
          ok: false, code: 'failed-precondition', reason: 'too-many-entries',
        });
      });

      it('removes a registration, also one that is no longer there', async () => {
        const store = memoryStore({ 'aircrafts/homeBase': { HBABC: true, HBKOF: true } });

        expect(await lists.removeAircraft({ store, list: 'homeBase', registration: 'HBABC' })).toEqual({
          ok: true, registrations: ['HBKOF'],
        });
        expect(await lists.removeAircraft({ store, list: 'homeBase', registration: 'HBABC' })).toEqual({
          ok: true, registrations: ['HBKOF'],
        });
      });

      it('knows no other list', async () => {
        await expect(lists.loadAircraftList({ store: memoryStore(), list: 'custom' }))
          .rejects.toThrow('Not an aircraft list');
        await expect(lists.loadAircraftList({ store: memoryStore(), list: 'toString' }))
          .rejects.toThrow('Not an aircraft list');
      });
    });
  });
});
