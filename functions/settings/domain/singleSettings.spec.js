/** @jest-environment node */
'use strict';

const { READERS, SINGLE_SETTINGS, settingValueOf, MAX_RETENTION_DAYS } = require('./singleSettings');

const setting = name => SINGLE_SETTINGS.find(entry => entry.name === name);
const valueOf = (name, value) => settingValueOf(setting(name), { value });
const INVALID = { validationErrors: [{ field: 'value', reason: 'invalid' }] };

describe('functions', () => {
  describe('settings/domain/singleSettings', () => {
    it('lists each setting once, with its node and readers', () => {
      const names = SINGLE_SETTINGS.map(entry => entry.name);
      expect(new Set(names).size).toBe(names.length);
      expect(SINGLE_SETTINGS.map(entry => [entry.name, entry.node, entry.read, typeof entry.inputOf])).toEqual([
        ['lock-date', 'lockDate', READERS.SIGNED_IN, 'function'],
        ['privacy-policy-url', 'privacyPolicyUrl', READERS.PUBLIC, 'function'],
        ['aerodrome-status-banner', 'aerodromeStatusBannerEnabled', READERS.PUBLIC, 'function'],
        ['movement-retention-days', 'movementRetentionDays', READERS.ADMIN, 'function'],
        ['message-retention-days', 'messageRetentionDays', READERS.ADMIN, 'function'],
        ['customs-sync-status', 'customsSyncStatus', READERS.ADMIN, 'undefined'],
        ['guest-access-token', 'guestAccessToken', READERS.ADMIN, 'undefined'],
        ['kiosk-access-token', 'kioskAccessToken', READERS.ADMIN, 'undefined'],
      ]);
    });

    it('requires a value in the body', () => {
      expect(settingValueOf(setting('lock-date'), {})).toEqual({
        validationErrors: [{ field: 'value', reason: 'required' }],
      });
    });

    describe('lock-date', () => {
      it('takes a time in ms or null', () => {
        expect(valueOf('lock-date', 1767225600000)).toEqual({ value: 1767225600000 });
        expect(valueOf('lock-date', 0)).toEqual({ value: 0 });
        expect(valueOf('lock-date', null)).toEqual({ value: null });
      });

      it.each([[-1], [1.5], ['2026-01-01'], [true], [{}], [253402300800000]])('refuses %p', value => {
        expect(valueOf('lock-date', value)).toEqual(INVALID);
      });

      it('reads a stored time, else null', () => {
        expect(setting('lock-date').fromStore(1767225600000)).toBe(1767225600000);
        expect(setting('lock-date').fromStore('2026-01-01')).toBeNull();
        expect(setting('lock-date').fromStore(null)).toBeNull();
      });
    });

    describe('privacy-policy-url', () => {
      it('takes an http(s) address, trimmed', () => {
        expect(valueOf('privacy-policy-url', ' https://example.ch/datenschutz ')).toEqual({
          value: 'https://example.ch/datenschutz',
        });
        expect(valueOf('privacy-policy-url', 'http://example.ch')).toEqual({ value: 'http://example.ch' });
      });

      it('removes the link with null or an empty address', () => {
        expect(valueOf('privacy-policy-url', null)).toEqual({ value: null });
        expect(valueOf('privacy-policy-url', '  ')).toEqual({ value: null });
      });

      it.each([['javascript:alert(1)'], ['www.example.ch'], ['https://user:pw@example.ch'], [42],
        [`https://example.ch/${'a'.repeat(2000)}`]])('refuses %p', value => {
        expect(valueOf('privacy-policy-url', value)).toEqual(INVALID);
      });

      it('reads only an address the footer links', () => {
        expect(setting('privacy-policy-url').fromStore('https://example.ch')).toBe('https://example.ch');
        expect(setting('privacy-policy-url').fromStore('javascript:alert(1)')).toBeNull();
      });
    });

    describe('aerodrome-status-banner', () => {
      it('takes a flag', () => {
        expect(valueOf('aerodrome-status-banner', true)).toEqual({ value: true });
        expect(valueOf('aerodrome-status-banner', false)).toEqual({ value: false });
        expect(valueOf('aerodrome-status-banner', null)).toEqual(INVALID);
        expect(valueOf('aerodrome-status-banner', 'true')).toEqual(INVALID);
      });

      it('is off unless stored as true', () => {
        expect(setting('aerodrome-status-banner').fromStore(true)).toBe(true);
        expect(setting('aerodrome-status-banner').fromStore(null)).toBe(false);
        expect(setting('aerodrome-status-banner').fromStore('true')).toBe(false);
      });
    });

    describe.each([['movement-retention-days'], ['message-retention-days']])('%s', name => {
      it('takes whole days from 1 up to the limit, or null', () => {
        expect(valueOf(name, 1)).toEqual({ value: 1 });
        expect(valueOf(name, MAX_RETENTION_DAYS)).toEqual({ value: MAX_RETENTION_DAYS });
        expect(valueOf(name, null)).toEqual({ value: null });
      });

      it.each([[0], [-3], [1.5], ['30'], [MAX_RETENTION_DAYS + 1]])('refuses %p', value => {
        expect(valueOf(name, value)).toEqual(INVALID);
      });

      it('reads stored whole days, else null', () => {
        expect(setting(name).fromStore(365)).toBe(365);
        expect(setting(name).fromStore(0)).toBeNull();
        expect(setting(name).fromStore('365')).toBeNull();
      });
    });

    it('reads the customs sync status as an object', () => {
      const status = { selfDeclarationEmails: { ok: true, at: 1 } };
      expect(setting('customs-sync-status').fromStore(status)).toBe(status);
      expect(setting('customs-sync-status').fromStore([1])).toBeNull();
      expect(setting('customs-sync-status').fromStore('x')).toBeNull();
    });

    it.each([['guest-access-token'], ['kiosk-access-token']])('reads the %s as a string', name => {
      expect(setting(name).fromStore('secret')).toBe('secret');
      expect(setting(name).fromStore('')).toBeNull();
      expect(setting(name).fromStore(null)).toBeNull();
    });
  });
});
