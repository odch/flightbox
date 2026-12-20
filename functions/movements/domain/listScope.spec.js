/** @jest-environment node */
'use strict';

const {
  LIST_SCOPES, isListOwner, isVerifiedOwner, listScopeOf, scopeNeedsLoginAdmin,
} = require('./listScope');
const { loadVariant } = require('./testing/projectPolicies');
const { ACTORS, factsFor } = require('./testing/readCases');
const domain = require('./index');

const { ALL, OWN, NONE } = LIST_SCOPES;

// Written out from the access matrix of the list (what the app listed
// before, by /admins and the read access list), not computed by the domain.
const EXPECTED = {
  lsze: {
    pilot: OWN,
    otherPilot: OWN,
    guest: NONE,
    kiosk: NONE,
    admin: ALL,
    adminWithoutEmail: ALL,
    staleAdmin: OWN,
    userWithoutEmail: NONE,
    longEmail: OWN,
    tooLongEmail: NONE,
    reader: ALL,
    // An unverified address owns nothing where logins are personal: it may
    // be another pilot's.
    unverifiedReader: NONE,
    pilotOtherCase: OWN,
    unverifiedPilot: NONE,
  },
  lspv: {
    pilot: OWN,
    otherPilot: OWN,
    // Refused by the use case before the scope matters.
    guest: ALL,
    kiosk: ALL,
    admin: ALL,
    adminWithoutEmail: ALL,
    staleAdmin: OWN,
    userWithoutEmail: ALL,
    longEmail: OWN,
    tooLongEmail: NONE,
    // The list ignores read access where access is shared, as the app.
    reader: OWN,
    unverifiedReader: OWN,
    pilotOtherCase: OWN,
    // Shared access lets every login read every movement: the own scope
    // narrows, it grants nothing.
    unverifiedPilot: OWN,
  },
};

const pilot = ACTORS.pilot;

// The admins of the read cases carry the admin flag of the app's UI
// (/logins/<uid>/admin) as well, as admins do; the cases below take the
// two flags apart.
const uiOf = actor => ({ loginAdmin: factsFor(actor).admin });

describe('functions', () => {
  describe('movements/domain/listScope', () => {
    it('names three scopes, frozen', () => {
      expect(Object.isFrozen(LIST_SCOPES)).toBe(true);
      expect(new Set([ALL, OWN, NONE]).size).toBe(3);
      expect(Object.keys(LIST_SCOPES).sort()).toEqual(['ALL', 'NONE', 'OWN']);
    });

    it('covers every actor of the read cases in the table', () => {
      expect(Object.keys(EXPECTED.lsze).sort()).toEqual(Object.keys(ACTORS).sort());
      expect(Object.keys(EXPECTED.lspv).sort()).toEqual(Object.keys(ACTORS).sort());
    });

    describe.each(['lsze', 'lspv'])('on %s', variantName => {
      const { policy } = loadVariant(variantName);

      it.each(Object.keys(ACTORS))('gives %s the scope of the table', name => {
        expect(listScopeOf(ACTORS[name], policy, factsFor(ACTORS[name]), uiOf(ACTORS[name])))
          .toBe(EXPECTED[variantName][name]);
      });

      it('gives an /admins admin all movements, whatever the actor says about being an admin', () => {
        const facts = { appUid: pilot.uid, admin: true, onReadAccessList: false };

        expect(listScopeOf({ ...pilot, isAdmin: false }, policy, facts, { loginAdmin: true })).toBe(ALL);
        expect(listScopeOf({ ...pilot, isAdmin: true }, policy, facts, { loginAdmin: true })).toBe(ALL);
      });

      it('does not take an admin without the app user as an admin', () => {
        const facts = { appUid: null, admin: true, onReadAccessList: false };

        expect(listScopeOf(pilot, policy, facts)).toBe(OWN);
      });

      it('does not take the actor\'s own admin claim without the /admins entry', () => {
        const facts = { appUid: pilot.uid, admin: false, onReadAccessList: false };

        expect(listScopeOf({ ...pilot, isAdmin: true }, policy, facts)).toBe(OWN);
      });

      it('gives an address of 255 characters nothing to list', () => {
        const actor = { ...pilot, uid: 'x-uid', email: `${'b'.repeat(243)}@example.com` };

        expect(actor.email).toHaveLength(255);
        expect(listScopeOf(actor, policy, factsFor(actor))).toBe(NONE);
      });

      it('gives an address with a control character nothing to list', () => {
        const actor = { ...pilot, uid: 'x-uid', email: 'pilot\n@example.com' };

        expect(listScopeOf(actor, policy, { appUid: 'x-uid', admin: false, onReadAccessList: false })).toBe(NONE);
      });
    });

    describe('personal access', () => {
      const { policy } = loadVariant('lsze');

      it('needs a verified address for the read access list', () => {
        const facts = { appUid: pilot.uid, admin: false, onReadAccessList: true };

        expect(listScopeOf({ ...pilot, emailVerified: true }, policy, facts)).toBe(ALL);
        expect(listScopeOf({ ...pilot, emailVerified: false }, policy, facts)).toBe(NONE);
      });

      it('gives own movements only to a verified address', () => {
        const facts = { appUid: pilot.uid, admin: false, onReadAccessList: false };

        expect(listScopeOf({ ...pilot, emailVerified: true }, policy, facts)).toBe(OWN);
        expect(listScopeOf({ ...pilot, emailVerified: false }, policy, facts)).toBe(NONE);
        expect(listScopeOf({ ...pilot, emailVerified: undefined }, policy, facts)).toBe(NONE);
        expect(listScopeOf({ ...pilot, emailVerified: 'true' }, policy, facts)).toBe(NONE);
      });

      it('never gives guest or kiosk the read access list', () => {
        const facts = { appUid: 'guest', admin: false, onReadAccessList: true };

        expect(listScopeOf({ ...pilot, uid: 'guest', isGuest: true }, policy, facts)).toBe(OWN);
        expect(listScopeOf({ ...pilot, uid: 'kiosk', isKiosk: true }, policy, facts)).toBe(OWN);
      });

      it('gives a login without address nothing', () => {
        const facts = { appUid: 'x-uid', admin: false, onReadAccessList: false };

        expect(listScopeOf({ ...pilot, uid: 'x-uid', email: null }, policy, facts)).toBe(NONE);
        expect(listScopeOf({ ...pilot, uid: 'x-uid', email: '' }, policy, facts)).toBe(NONE);
      });
    });

    // The app chose its query by the UI's admin flag (/logins/<uid>/admin)
    // or read access, and the own query for every other login with an
    // address; the list keeps that, within what the caller may read.
    describe('the admin flag of the UI', () => {
      const adminFacts = { appUid: pilot.uid, admin: true, onReadAccessList: false };
      const plainFacts = { appUid: pilot.uid, admin: false, onReadAccessList: false };

      it('gives an /admins admin with an address but without the UI flag its own movements where logins are personal', () => {
        const { policy } = loadVariant('lsze');

        expect(listScopeOf(pilot, policy, adminFacts, { loginAdmin: false })).toBe(OWN);
        expect(listScopeOf(pilot, policy, adminFacts)).toBe(OWN);
        expect(listScopeOf(pilot, policy, adminFacts, { loginAdmin: true })).toBe(ALL);
        // An admin may read every movement: its own query needs no proof
        expect(listScopeOf({ ...pilot, emailVerified: false }, policy, adminFacts, { loginAdmin: false })).toBe(OWN);
      });

      it('gives an /admins admin without an address all movements, with or without the UI flag', () => {
        const { policy } = loadVariant('lsze');
        const actor = { ...pilot, email: null };

        expect(listScopeOf(actor, policy, adminFacts, { loginAdmin: false })).toBe(ALL);
        expect(listScopeOf(actor, policy, adminFacts, { loginAdmin: true })).toBe(ALL);
      });

      it('never widens the list of a login with only the UI flag where logins are personal', () => {
        const { policy } = loadVariant('lsze');

        expect(listScopeOf(pilot, policy, plainFacts, { loginAdmin: true })).toBe(OWN);
        expect(listScopeOf({ ...pilot, emailVerified: false }, policy, plainFacts, { loginAdmin: true })).toBe(NONE);
      });

      it('gives a login with only the UI flag all movements where access is shared', () => {
        const { policy } = loadVariant('lspv');

        expect(listScopeOf(pilot, policy, plainFacts, { loginAdmin: true })).toBe(ALL);
        expect(listScopeOf(pilot, policy, plainFacts, { loginAdmin: false })).toBe(OWN);
      });

      it('gives an /admins admin with an address but without the UI flag its own movements where access is shared', () => {
        const { policy } = loadVariant('lspv');

        expect(listScopeOf(pilot, policy, adminFacts, { loginAdmin: false })).toBe(OWN);
        expect(listScopeOf(pilot, policy, adminFacts, { loginAdmin: true })).toBe(ALL);
      });

      it('lets read access decide alone', () => {
        const { policy } = loadVariant('lsze');
        const facts = { ...adminFacts, onReadAccessList: true };

        expect(listScopeOf(pilot, policy, facts, { loginAdmin: false })).toBe(ALL);
      });

      describe('scopeNeedsLoginAdmin', () => {
        const personal = loadVariant('lsze').policy;
        const shared = loadVariant('lspv').policy;

        it('asks for the flag only when it decides the scope', () => {
          expect(scopeNeedsLoginAdmin(pilot, personal, adminFacts)).toBe(true);
          expect(scopeNeedsLoginAdmin(pilot, personal, plainFacts)).toBe(false);
          expect(scopeNeedsLoginAdmin(pilot, personal, { ...adminFacts, onReadAccessList: true })).toBe(false);
          expect(scopeNeedsLoginAdmin({ ...pilot, email: null }, personal, adminFacts)).toBe(false);
          expect(scopeNeedsLoginAdmin(pilot, shared, plainFacts)).toBe(true);
          expect(scopeNeedsLoginAdmin(pilot, shared, adminFacts)).toBe(true);
          expect(scopeNeedsLoginAdmin({ ...pilot, email: null }, shared, plainFacts)).toBe(false);
          expect(scopeNeedsLoginAdmin({ ...pilot, email: '' }, shared, plainFacts)).toBe(false);
        });
      });
    });

    describe('shared access', () => {
      const { policy } = loadVariant('lspv');

      it('gives a login with an address its own movements only, also with read access', () => {
        const facts = { appUid: pilot.uid, admin: false, onReadAccessList: true };

        expect(listScopeOf(pilot, policy, facts)).toBe(OWN);
      });

      it('narrows an unverified address to its own movements as well', () => {
        const facts = { appUid: pilot.uid, admin: false, onReadAccessList: false };

        expect(listScopeOf({ ...pilot, emailVerified: false }, policy, facts)).toBe(OWN);
      });

      it('gives a static login without address all movements', () => {
        const facts = { appUid: 'static-uid', admin: false, onReadAccessList: false };

        expect(listScopeOf({ ...pilot, uid: 'static-uid', email: null }, policy, facts)).toBe(ALL);
        expect(listScopeOf({ ...pilot, uid: 'static-uid', email: '' }, policy, facts)).toBe(ALL);
      });
    });

    describe('isListOwner', () => {
      it('accepts an address of 1 to 254 characters', () => {
        expect(isListOwner('a')).toBe(true);
        expect(isListOwner('pilot@example.com')).toBe(true);
        expect(isListOwner(ACTORS.longEmail.email)).toBe(true);
        expect(ACTORS.longEmail.email).toHaveLength(254);
      });

      it('refuses longer addresses', () => {
        expect(ACTORS.tooLongEmail.email).toHaveLength(255);
        expect(isListOwner(ACTORS.tooLongEmail.email)).toBe(false);
        expect(isListOwner('a'.repeat(1000))).toBe(false);
      });

      it('refuses control characters', () => {
        expect(isListOwner('pilot\u0000@example.com')).toBe(false);
        expect(isListOwner('pilot@example.com\n')).toBe(false);
        expect(isListOwner('\u001f')).toBe(false);
      });

      it.each([[''], [null], [undefined], [5], [{}], [['a']]])('refuses %j', value => {
        expect(isListOwner(value)).toBe(false);
      });
    });

    it('is re-exported by the domain', () => {
      expect(domain.LIST_SCOPES).toBe(LIST_SCOPES);
      expect(domain.isListOwner).toBe(isListOwner);
      expect(domain.listScopeOf).toBe(listScopeOf);
      expect(domain.scopeNeedsLoginAdmin).toBe(scopeNeedsLoginAdmin);
      expect(domain.isVerifiedOwner).toBe(isVerifiedOwner);
    });

    describe('isVerifiedOwner', () => {
      it('needs a verified address that can own movements', () => {
        expect(isVerifiedOwner({ email: 'pilot@example.com', emailVerified: true })).toBe(true);
        expect(isVerifiedOwner({ email: 'pilot@example.com', emailVerified: false })).toBe(false);
        expect(isVerifiedOwner({ email: 'pilot@example.com' })).toBe(false);
        expect(isVerifiedOwner({ email: ACTORS.tooLongEmail.email, emailVerified: true })).toBe(false);
        expect(isVerifiedOwner({ email: null, emailVerified: true })).toBe(false);
      });
    });
  });
});
