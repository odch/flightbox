/** @jest-environment node */
'use strict';

const {
  MAX_LENGTHS,
  policyDetailsOf,
  policyFromStore,
  policyPageUrl,
  isPolicyPageLinked,
  missingRetentionPeriods,
} = require('./privacyPolicy');

const BODY = {
  operator: ' AeroClub Muster ',
  address: 'Flugplatz 1\r\n3368 Bleienbach',
  email: 'datenschutz@example.ch',
  customs: true,
  additions: '',
  textVersion: 1,
};

const DETAILS = {
  ...BODY,
  operator: 'AeroClub Muster',
  address: 'Flugplatz 1\n3368 Bleienbach',
  additions: null,
};

describe('functions', () => {
  describe('settings/domain/privacyPolicy', () => {
    it('trims the entries and stores empty optional ones as null', () => {
      expect(policyDetailsOf(BODY)).toEqual({ details: DETAILS });
    });

    it('names every invalid entry', () => {
      expect(policyDetailsOf({})).toEqual({
        validationErrors: [
          { field: 'operator', reason: 'required' },
          { field: 'address', reason: 'required' },
          { field: 'email', reason: 'required' },
          { field: 'customs', reason: 'invalid' },
          { field: 'textVersion', reason: 'invalid' },
        ],
      });
    });

    it.each([
      ['operator', 7, 'invalid'],
      ['operator', '   ', 'required'],
      ['operator', 'x'.repeat(MAX_LENGTHS.operator + 1), 'too-long'],
      ['email', 'example.ch', 'invalid'],
      ['email', 'a b@example.ch', 'invalid'],
      ['additions', 'x'.repeat(MAX_LENGTHS.additions + 1), 'too-long'],
      ['customs', 'yes', 'invalid'],
      ['textVersion', 0, 'invalid'],
      ['textVersion', 1.5, 'invalid'],
    ])('refuses %s: %p (%s)', (field, value, reason) => {
      expect(policyDetailsOf({ ...BODY, [field]: value })).toEqual({ validationErrors: [{ field, reason }] });
    });

    it('reads the stored policy, whose empty entries the database leaves out', () => {
      const { additions, ...stored } = DETAILS;
      const publishedAt = '2026-12-29T10:00:00.000Z';
      expect(policyFromStore({ ...stored, publishedAt })).toEqual({ ...DETAILS, publishedAt });
    });

    it.each([
      ['nothing', null],
      ['a text', 'policy'],
      ['no publication time', DETAILS],
      ['no operator', { ...DETAILS, operator: undefined, publishedAt: '2026-12-29T10:00:00.000Z' }],
    ])('has no policy for %s', (_, stored) => {
      expect(policyFromStore(stored)).toBeNull();
    });

    it('links the page only with its own address', () => {
      const appUrl = 'https://lspl.flightbox.aero';
      expect(policyPageUrl(appUrl)).toBe('https://lspl.flightbox.aero/#/privacy');
      expect(isPolicyPageLinked('https://lspl.flightbox.aero/#/privacy', appUrl)).toBe(true);
      expect(isPolicyPageLinked('https://www.example.ch/datenschutz', appUrl)).toBe(false);
      expect(isPolicyPageLinked(null, appUrl)).toBe(false);
    });

    it('needs the PPR period only where there are PPR requests', () => {
      const retention = { movements: null, messages: 90, ppr: null };
      expect(missingRetentionPeriods(retention, { pprEnabled: true })).toEqual(['movements', 'ppr']);
      expect(missingRetentionPeriods(retention, { pprEnabled: false })).toEqual(['movements']);
    });
  });
});
