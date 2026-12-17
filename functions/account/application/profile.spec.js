'use strict';

const {
  loadProfile,
  changeProfile,
  addAircraft,
  updateAircraft,
  removeAircraft,
  recordPrivacyPolicyAcceptance,
} = require('./profile');

const copy = value => (value === undefined || value === null ? null : JSON.parse(JSON.stringify(value)));

// Like the Admin SDK without a cache: `change` runs the update first with
// null, then again with the stored value, and commits the second result.
function fakeStore(initial = null) {
  let stored = copy(initial);
  return {
    stored: () => stored,
    load: jest.fn(async () => copy(stored)),
    change: jest.fn(async (uid, fn) => {
      fn(null);
      stored = copy(fn(copy(stored)));
      return copy(stored);
    }),
  };
}

const actorOf = overrides => ({
  uid: 'alice-uid',
  email: 'alice@example.com',
  emailVerified: true,
  isAdmin: false,
  isGuest: false,
  isKiosk: false,
  ...overrides,
});

const C172 = { immatriculation: 'HBKOF', aircraftType: 'C172', mtow: 1043, aircraftCategory: 'Flugzeug' };
const DG800 = { immatriculation: 'HBSGW', aircraftType: 'DG-800', mtow: 525, aircraftCategory: 'Motorsegler' };
const NOW = Date.UTC(2026, 11, 16, 9, 30);
const ISO = '2026-12-16T09:30:00.000Z';

const SHARED_SESSION = { ok: false, code: 'permission-denied', reason: 'shared-session' };
const UNSUPPORTED_UID = { ok: false, code: 'failed-precondition', reason: 'unsupported-uid' };

// Each use case with the arguments it takes besides actor and profileStore
const USE_CASES = [
  ['loadProfile', loadProfile, {}],
  ['changeProfile', changeProfile, { changes: { firstname: 'Max' } }],
  ['addAircraft', addAircraft, { aircraft: { immatriculation: 'HBKOF' } }],
  ['updateAircraft', updateAircraft, { immatriculation: 'HBKOF', aircraft: { immatriculation: 'HBKOF' } }],
  ['removeAircraft', removeAircraft, { immatriculation: 'HBKOF' }],
  ['recordPrivacyPolicyAcceptance', recordPrivacyPolicyAcceptance, { now: () => NOW }],
];
const WRITES = USE_CASES.filter(([name]) => name !== 'loadProfile');

describe('functions', () => {
  describe('account/application/profile', () => {
    describe('shared sessions', () => {
      it.each(USE_CASES)('%s refuses the guest session without touching the store', async (_, useCase, args) => {
        const profileStore = fakeStore({ firstname: 'Guest', aircrafts: [C172] });
        const now = jest.fn(() => NOW);

        expect(await useCase({ actor: actorOf({ uid: 'guest', isGuest: true }), profileStore, ...args, now })).toEqual(
          SHARED_SESSION,
        );
        expect(profileStore.load).not.toHaveBeenCalled();
        expect(profileStore.change).not.toHaveBeenCalled();
        expect(now).not.toHaveBeenCalled();
      });

      it.each(USE_CASES)('%s refuses the kiosk session without touching the store', async (_, useCase, args) => {
        const profileStore = fakeStore();

        expect(await useCase({ actor: actorOf({ uid: 'kiosk', isKiosk: true }), profileStore, ...args })).toEqual(
          SHARED_SESSION,
        );
        expect(profileStore.load).not.toHaveBeenCalled();
        expect(profileStore.change).not.toHaveBeenCalled();
      });
    });

    describe('a uid that is no database key', () => {
      it.each([[''], ['a.b'], ['a/b'], ['a#b']])('answers %p an empty profile without a read', async uid => {
        const profileStore = fakeStore({ firstname: 'Max' });

        expect(await loadProfile({ actor: actorOf({ uid }), profileStore })).toEqual({ ok: true, profile: {} });
        expect(profileStore.load).not.toHaveBeenCalled();
      });

      it.each(WRITES)('%s refuses it without a write', async (_, useCase, args) => {
        const profileStore = fakeStore();
        const now = jest.fn(() => NOW);

        expect(await useCase({ actor: actorOf({ uid: 'login.x' }), profileStore, ...args, now })).toEqual(
          UNSUPPORTED_UID,
        );
        expect(profileStore.change).not.toHaveBeenCalled();
      });
    });

    // Every write is one transaction; a read before it would decide on a
    // value another write may change in between
    describe('the writes', () => {
      it.each(WRITES)('%s reads nothing outside the transaction', async (_, useCase, args) => {
        const profileStore = fakeStore({ firstname: 'Max', aircrafts: [C172] });

        await useCase({ actor: actorOf(), profileStore, ...args });

        expect(profileStore.load).not.toHaveBeenCalled();
        expect(profileStore.change).toHaveBeenCalledTimes(1);
        expect(profileStore.change).toHaveBeenCalledWith('alice-uid', expect.any(Function));
      });

      // The store answers what it committed; that is what the view shows,
      // not the result of the last run of the update
      it.each(WRITES)('%s answers the view of the value the store committed', async (_, useCase, args) => {
        const profileStore = fakeStore({ firstname: 'Max', aircrafts: [C172] });
        profileStore.change.mockImplementation(async (uid, fn) => {
          fn({ firstname: 'Max', aircrafts: [C172] });
          return { firstname: 'Committed', uid: 'alice-uid', aircrafts: [DG800] };
        });

        expect(await useCase({ actor: actorOf(), profileStore, ...args })).toEqual(
          expect.objectContaining({ ok: true, profile: { firstname: 'Committed', aircrafts: [DG800] } }),
        );
      });
    });

    describe('loadProfile', () => {
      it('answers the view of the own profile', async () => {
        const profileStore = fakeStore({ firstname: 'Max', uid: 'x', ...C172 });

        expect(await loadProfile({ actor: actorOf(), profileStore })).toEqual({
          ok: true,
          profile: { firstname: 'Max', aircrafts: [C172] },
        });
        expect(profileStore.load).toHaveBeenCalledTimes(1);
        expect(profileStore.load).toHaveBeenCalledWith('alice-uid');
      });

      it('answers no profile as an empty one', async () => {
        expect(await loadProfile({ actor: actorOf(), profileStore: fakeStore() })).toEqual({ ok: true, profile: {} });
      });

      it('rejects when the store fails', async () => {
        const profileStore = fakeStore();
        profileStore.load.mockRejectedValue(new Error('database down'));

        await expect(loadProfile({ actor: actorOf(), profileStore })).rejects.toThrow('database down');
      });
    });

    describe('changeProfile', () => {
      it('writes the changes and answers the stored view', async () => {
        const profileStore = fakeStore({ firstname: 'Max', phone: '079', centralProfileSyncedAt: 'x' });

        expect(
          await changeProfile({ actor: actorOf(), profileStore, changes: { firstname: 'Moritz', phone: null } }),
        ).toEqual({ ok: true, profile: { firstname: 'Moritz', centralProfileSyncedAt: 'x' } });
        expect(profileStore.change).toHaveBeenCalledTimes(1);
        expect(profileStore.change).toHaveBeenCalledWith('alice-uid', expect.any(Function));
        expect(profileStore.stored()).toEqual({ firstname: 'Moritz', centralProfileSyncedAt: 'x' });
      });

      it('answers an empty profile when nothing is left', async () => {
        const profileStore = fakeStore({ firstname: 'Max' });

        expect(await changeProfile({ actor: actorOf(), profileStore, changes: { firstname: null } })).toEqual({
          ok: true,
          profile: {},
        });
        expect(profileStore.stored()).toBeNull();
      });

      it('rejects when the store fails', async () => {
        const profileStore = fakeStore();
        profileStore.change.mockRejectedValue(new Error('database down'));

        await expect(
          changeProfile({ actor: actorOf(), profileStore, changes: { firstname: 'Max' } }),
        ).rejects.toThrow('database down');
      });
    });

    describe('addAircraft', () => {
      it('adds the aircraft', async () => {
        const profileStore = fakeStore({ aircrafts: [DG800] });

        expect(await addAircraft({ actor: actorOf(), profileStore, aircraft: { ...C172 } })).toEqual({
          ok: true,
          changed: true,
          profile: { aircrafts: [C172, DG800] },
        });
        expect(profileStore.change).toHaveBeenCalledWith('alice-uid', expect.any(Function));
      });

      it('answers a listed registration as unchanged', async () => {
        const profileStore = fakeStore({ aircrafts: [C172] });

        expect(await addAircraft({ actor: actorOf(), profileStore, aircraft: { immatriculation: 'HBKOF' } })).toEqual({
          ok: true,
          changed: false,
          profile: { aircrafts: [C172] },
        });
      });

      // The first run (with null) would add it; the committed run refuses
      it('takes the outcome of the committed run', async () => {
        const full = Array.from({ length: 50 }, (_, index) => ({ immatriculation: `HB${100 + index}` }));
        const profileStore = fakeStore({ aircrafts: full });

        expect(await addAircraft({ actor: actorOf(), profileStore, aircraft: { immatriculation: 'HBZZZ' } })).toEqual({
          ok: false,
          code: 'failed-precondition',
          reason: 'too-many-aircraft',
        });
        expect(profileStore.stored()).toEqual({ aircrafts: full });
      });
    });

    describe('updateAircraft', () => {
      it('replaces the aircraft', async () => {
        const profileStore = fakeStore({ aircrafts: [C172, DG800] });

        expect(
          await updateAircraft({
            actor: actorOf(),
            profileStore,
            immatriculation: 'HBKOF',
            aircraft: { immatriculation: 'HBZZZ', aircraftType: 'C182' },
          }),
        ).toEqual({
          ok: true,
          changed: true,
          profile: {
            aircrafts: [DG800, { immatriculation: 'HBZZZ', aircraftType: 'C182', mtow: null, aircraftCategory: null }],
          },
        });
      });

      // The second call: the first run (with null) finds nothing, the
      // committed run finds it, and its outcome counts.
      it('answers a registration that is not listed as not found', async () => {
        const profileStore = fakeStore({ aircrafts: [C172] });

        expect(
          await updateAircraft({
            actor: actorOf(),
            profileStore,
            immatriculation: 'HBXXX',
            aircraft: { immatriculation: 'HBXXX' },
          }),
        ).toEqual({ ok: false, code: 'not-found', reason: 'aircraft-not-found' });
        expect(profileStore.stored()).toEqual({ aircrafts: [C172] });

        expect(
          (
            await updateAircraft({
              actor: actorOf(),
              profileStore,
              immatriculation: 'HBKOF',
              aircraft: { immatriculation: 'HBKOF', aircraftType: 'C172S' },
            })
          ).ok,
        ).toBe(true);
      });

      // A type stored before the limit of 20 characters
      it('keeps a type above 20 characters of the replaced aircraft and refuses a changed one', async () => {
        const porter = { immatriculation: 'HBFKA', aircraftType: 'Pilatus PC-6/B2-H4 Porter' };
        const profileStore = fakeStore({ aircrafts: [porter] });

        expect(
          await updateAircraft({
            actor: actorOf(),
            profileStore,
            immatriculation: 'HBFKA',
            aircraft: { ...porter, aircraftType: 'Pilatus PC-6/B2-H4 Turbo' },
          }),
        ).toEqual({
          ok: false,
          code: 'invalid-argument',
          validationErrors: [{ field: 'aircraftType', reason: 'too-long' }],
        });
        expect(profileStore.stored()).toEqual({ aircrafts: [porter] });

        expect(
          await updateAircraft({
            actor: actorOf(),
            profileStore,
            immatriculation: 'HBFKA',
            aircraft: { ...porter, mtow: 2800 },
          }),
        ).toEqual({
          ok: true,
          changed: true,
          profile: { aircrafts: [{ ...porter, mtow: 2800, aircraftCategory: null }] },
        });
        expect(profileStore.stored()).toEqual({ aircrafts: [{ ...porter, mtow: 2800 }] });
      });
    });

    describe('removeAircraft', () => {
      it('removes the aircraft', async () => {
        const profileStore = fakeStore({ firstname: 'Max', aircrafts: [C172, DG800] });

        expect(await removeAircraft({ actor: actorOf(), profileStore, immatriculation: 'HBKOF' })).toEqual({
          ok: true,
          changed: true,
          profile: { firstname: 'Max', aircrafts: [DG800] },
        });
      });

      it('answers no match as unchanged', async () => {
        const profileStore = fakeStore({ aircrafts: [C172] });

        expect(await removeAircraft({ actor: actorOf(), profileStore, immatriculation: 'HBXXX' })).toEqual({
          ok: true,
          changed: false,
          profile: { aircrafts: [C172] },
        });
      });
    });

    describe('recordPrivacyPolicyAcceptance', () => {
      it('records the acceptance at the time of the clock, read once', async () => {
        const profileStore = fakeStore({ firstname: 'Max' });
        const now = jest.fn(() => NOW);

        expect(await recordPrivacyPolicyAcceptance({ actor: actorOf(), profileStore, now })).toEqual({
          ok: true,
          recorded: true,
          profile: { firstname: 'Max', privacyPolicyAcceptedAt: ISO },
        });
        expect(now).toHaveBeenCalledTimes(1);
        expect(profileStore.stored()).toEqual({ firstname: 'Max', privacyPolicyAcceptedAt: ISO });
      });

      // The first run (with null) would record it; the committed run keeps it
      it('keeps an acceptance that is recorded already', async () => {
        const profileStore = fakeStore({ privacyPolicyAcceptedAt: '2026-12-01T10:00:00.000Z' });
        const now = jest.fn(() => NOW);

        expect(await recordPrivacyPolicyAcceptance({ actor: actorOf(), profileStore, now })).toEqual({
          ok: true,
          recorded: false,
          profile: { privacyPolicyAcceptedAt: '2026-12-01T10:00:00.000Z' },
        });
        expect(now).toHaveBeenCalledTimes(1);
      });
    });
  });
});
