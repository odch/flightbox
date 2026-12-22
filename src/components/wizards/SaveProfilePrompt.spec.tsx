import React from 'react';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import { renderWithTheme, screen, fireEvent, act } from '../../../test/renderWithTheme';

// Answers the key, and keeps the values it was called with.
const mockT = jest.fn((key: string) => key);

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

jest.mock('../MaterialIcon', () => () => null);

import SaveProfilePrompt from './SaveProfilePrompt';
import { addAircraft, loadProfile, saveProfile, updateAircraft } from '../../modules/profile';
import de from '../../locales/de.json';
import en from '../../locales/en.json';

const { profileChangesOf } = require('../../../functions/account/domain/profile');

const CENTRAL_SIGN_IN = {
  issuer: 'https://app.dev.flightbox.aero',
  jwksUri: 'https://app.dev.flightbox.aero/oidc/jwks',
  clientId: 'flightbox-web-lsze-test',
  redirectUri: 'https://lsze-test.web.app/central-sign-in',
  profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile',
};

const AUTH = { uid: 'u1', email: 'erika@example.ch', guest: false, kiosk: false };
const VALUES = { immatriculation: 'HBXYZ', aircraftType: 'C172', mtow: 1043 };

interface Options {
  auth?: Record<string, unknown>;
  values?: Record<string, unknown>;
}

// The profile is undefined until it is loaded (profile/reducer.ts).
type Profile = Record<string, unknown> | undefined;

const stateWith = (profile: Profile, { auth = AUTH, values = VALUES }: Options = {}) => ({
  auth: { data: auth },
  profile: { profile },
  ui: { wizard: { values } },
});

const renderWith = (profile: Profile, options: Options = {}) => {
  const state = stateWith(profile, options);
  const store = { getState: () => state, subscribe: () => () => undefined, dispatch: jest.fn() };
  return { store, ...renderWithTheme(<Provider store={store as any}><SaveProfilePrompt/></Provider>) };
};

const PROFILE = { firstname: 'Erika', lastname: 'Muster', aircrafts: [{ immatriculation: 'HBABC' }] };
// Taken over from the pilot app: changed there, which sends it to every
// instance.
const SYNCED_AT = '2026-12-13T10:00:00.000Z';
const LINKED = { ...PROFILE, centralProfileSyncedAt: SYNCED_AT };
// The movement's aircraft (VALUES) as the profile keeps it.
const HBXYZ = { immatriculation: 'HBXYZ', aircraftType: 'C172', mtow: 1043, aircraftCategory: null };
// The pilot app's aircraft page, on the origin of profileUrl.
const APP_AIRCRAFT_PAGE = 'https://app.dev.flightbox.aero/profile/aircraft';
// Its form «Flugzeug hinzufügen», filled with the movement's aircraft
// (VALUES); the fragment is the id of the form's heading, so the browser
// scrolls there.
const SAVE_HBXYZ_URL = `${APP_AIRCRAFT_PAGE}?immatriculation=HBXYZ&aircraftType=C172&mtow=1043#add-aircraft`;

const relOf = (element: HTMLElement) => (element.getAttribute('rel') || '').split(/\s+/);

// A store whose profile changes as the page's does (loaded, or changed in
// the pilot app and read again); it keeps the actions the prompt
// dispatches.
const SET_PROFILE = 'TEST_SET_PROFILE';

const renderWithStore = (profile: Profile, options: Options = {}) => {
  const dispatched: Array<{ type: string }> = [];
  const store = createStore((state: any = stateWith(profile, options), action: any) => {
    if (action.type === SET_PROFILE) {
      return stateWith(action.profile, options);
    }
    if (!action.type.startsWith('@@redux/')) {
      dispatched.push(action);
    }
    return state;
  });
  const view = renderWithTheme(<Provider store={store}><SaveProfilePrompt/></Provider>);
  const setProfile = (next: Profile) => act(() => {
    store.dispatch({ type: SET_PROFILE, profile: next });
  });
  return { ...view, dispatched, setProfile };
};

// The pilot switches to another tab (the pilot app's) and back.
const showTab = (visibility: 'hidden' | 'visible') => act(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  document.dispatchEvent(new Event('visibilitychange'));
});

// The pilot follows the prompt's link (its «Speichern», specified below).
const followLink = () => fireEvent.click(screen.getByRole('link'));

describe('SaveProfilePrompt', () => {
  beforeEach(() => {
    mockT.mockClear();
    (global as any).__CONF__ = { profileEnabled: true };
    (global as any).__CENTRAL_SIGN_IN__ = CENTRAL_SIGN_IN;
  });

  afterEach(() => {
    delete (global as any).__CONF__;
    delete (global as any).__CENTRAL_SIGN_IN__;
    delete (document as any).visibilityState;
  });

  it('offers to save a new aircraft to the profile', () => {
    renderWith(PROFILE);
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'common.save' })).toBeTruthy();
  });

  // A profile taken over from the pilot app is changed there, which sends
  // it to every instance: «Speichern» opens the profile there, the aircraft
  // filled in its form, where the pilot adds it. The prompt reads as for
  // any profile; it does not tell the pilot where the profile is kept.
  it('asks to save a new aircraft to a profile from the pilot app as to any profile', () => {
    renderWith(LINKED);
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
    expect(mockT).toHaveBeenCalledWith(
      'profile.saveAircraftPrompt', expect.objectContaining({ immatriculation: 'HBXYZ' }));
  });

  it('saves the aircraft of a profile from the pilot app there: «Speichern» opens its form in a new tab', () => {
    renderWith(LINKED);
    const save = screen.getByRole('link', { name: 'common.save' });
    expect(save).toHaveAttribute('href', SAVE_HBXYZ_URL);
    expect(save).toHaveAttribute('target', '_blank');
    expect(relOf(save)).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
    // Saved there, not here: no button that saves here.
    expect(screen.queryByRole('button', { name: 'common.save' })).toBeNull();
  });

  it.each([
    ['no aircraft', { firstname: 'Erika', lastname: 'Muster', centralProfileSyncedAt: SYNCED_AT }],
    ['no name', { aircrafts: PROFILE.aircrafts, centralProfileSyncedAt: SYNCED_AT }],
  ])('asks the same where the profile from the pilot app has %s', (label, profile) => {
    renderWith(profile);
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'common.save' })).toHaveAttribute('href', SAVE_HBXYZ_URL);
    expect(screen.queryByText('profile.saveDetailsPrompt')).toBeNull();
    expect(screen.queryByText('profile.saveNameAndPhonePrompt')).toBeNull();
    expect(screen.queryByRole('button', { name: 'common.save' })).toBeNull();
  });

  // The link fills the form with the values the movement has: each only
  // when the movement has it (not null, not empty, the MTOW a number
  // above 0), always in this order, URL-encoded. The wizard's MTOW field
  // takes 0, which is no MTOW: the pilot fills it in there.
  it.each([
    ['its immatriculation alone', { immatriculation: 'HBXYZ' }, 'immatriculation=HBXYZ'],
    ['all its values, in a fixed order',
      { aircraftCategory: 'Flugzeug', mtow: 1043, aircraftType: 'C172', immatriculation: 'HBXYZ' },
      'immatriculation=HBXYZ&aircraftType=C172&mtow=1043&aircraftCategory=Flugzeug'],
    ['no empty values', { immatriculation: 'HBXYZ', aircraftType: '', mtow: null, aircraftCategory: '' },
      'immatriculation=HBXYZ'],
    ['no MTOW of 0', { immatriculation: 'HBXYZ', aircraftType: 'C172', mtow: 0, aircraftCategory: 'Flugzeug' },
      'immatriculation=HBXYZ&aircraftType=C172&aircraftCategory=Flugzeug'],
    ['no MTOW that is not a number', { immatriculation: 'HBXYZ', mtow: '1043' }, 'immatriculation=HBXYZ'],
    ['values that need encoding',
      { immatriculation: 'HBXYZ', aircraftType: 'C 172/B&x', aircraftCategory: 'Ballon (Heissluft)' },
      'immatriculation=HBXYZ&aircraftType=C+172%2FB%26x&aircraftCategory=Ballon+%28Heissluft%29'],
  ])('fills the form with what the movement has: %s', (label, values, query) => {
    renderWith(LINKED, { values });
    expect(screen.getByRole('link', { name: 'common.save' }))
      .toHaveAttribute('href', `${APP_AIRCRAFT_PAGE}?${query}#add-aircraft`);
  });

  it.each([
    ['as flown', { ...LINKED, aircrafts: [HBXYZ] }],
    ['with another type, MTOW and category', {
      ...LINKED,
      aircrafts: [
        { immatriculation: 'HBABC' },
        { immatriculation: 'HBXYZ', aircraftType: 'C182', mtow: 1406, aircraftCategory: 'Flugzeug' },
      ],
    }],
    ['without a name', { aircrafts: [HBXYZ], centralProfileSyncedAt: SYNCED_AT }],
  ])('asks nothing where the profile from the pilot app has the aircraft (%s)', (label, profile) => {
    const { container, store } = renderWith(profile);
    expect(container.textContent).toBe('');
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  it('writes nothing to the profile here, also not when the pilot follows «Speichern»', () => {
    const { store } = renderWith(LINKED);
    fireEvent.click(screen.getByRole('link', { name: 'common.save' }));
    expect(store.dispatch).not.toHaveBeenCalled();
    expect(screen.queryByText('common.saved')).toBeNull();
  });

  it('lets the pilot dismiss the prompt', () => {
    const { container, store } = renderWith(LINKED);
    fireEvent.click(screen.getByRole('button', { name: 'dismiss' }));
    expect(container.textContent).toBe('');
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  it('asks as before where the instance takes no profile over', () => {
    (global as any).__CENTRAL_SIGN_IN__ = { ...CENTRAL_SIGN_IN, profileUrl: undefined };
    renderWith({ ...PROFILE, centralProfileSyncedAt: '2026-12-13T10:00:00.000Z' });
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
  });

  it.each([
    ['a profile changed here', PROFILE, CENTRAL_SIGN_IN],
    ['an instance without the central login', LINKED, undefined],
    ['an instance that takes no profile over', LINKED, { ...CENTRAL_SIGN_IN, profileUrl: undefined }],
    ['a pilot app on an address that is not https', LINKED,
      { ...CENTRAL_SIGN_IN, profileUrl: 'http://app.example.ch/flightbox/profile' }],
  ])('offers to save here and links to no pilot app for %s', (label, profile, config) => {
    (global as any).__CENTRAL_SIGN_IN__ = config;
    renderWith(profile);
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'common.save' })).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each([
    ['the pilot\'s name and phone', { aircrafts: PROFILE.aircrafts }, 'profile.saveNameAndPhonePrompt'],
    ['the aircraft\'s new details', { ...PROFILE, aircrafts: [{ ...HBXYZ, aircraftType: 'C182' }] },
      'profile.updateAircraftPrompt'],
  ])('offers to save %s where the profile is changed here', (label, profile, key) => {
    renderWith(profile);
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'common.save' })).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('saves a new aircraft to the profile here when the pilot accepts', () => {
    const { store } = renderWith(PROFILE);
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(store.dispatch).toHaveBeenCalledWith(addAircraft(HBXYZ));
    expect(screen.getByText('common.saved')).toBeTruthy();
  });

  it.each([
    ['for a guest', { auth: { ...AUTH, guest: true } }, true],
    ['for a kiosk', { auth: { ...AUTH, kiosk: true } }, true],
    ['where the instance keeps no profiles', {}, false],
    ['without an immatriculation', { values: { aircraftType: 'C172', mtow: 1043 } }, true],
  ])('shows nothing %s, also where the profile comes from the pilot app', (label, options, profileEnabled) => {
    (global as any).__CONF__ = { profileEnabled };
    for (const profile of [PROFILE, LINKED, {}]) {
      const { container, unmount } = renderWith(profile, options);
      expect(container.textContent).toBe('');
      unmount();
    }
  });

  // Before the profile is loaded the page cannot know what it holds, nor
  // whether it comes from the pilot app: a save would overwrite it.
  it.each([
    ['a profile changed here', PROFILE, 'button'],
    ['a profile from the pilot app', LINKED, 'link'],
  ])('asks nothing before the profile is loaded, then as for %s', (label, profile, role) => {
    const { container, dispatched, setProfile } = renderWithStore(undefined);
    expect(container.textContent).toBe('');

    setProfile(profile);
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
    expect(screen.getByRole(role, { name: 'common.save' })).toBeTruthy();
    expect(dispatched).toEqual([]);
  });

  // Where the profile has the address the pilot signs in with, one entered
  // for the movement is not kept: the offer there names what it saves.
  describe('for a profile without a first or last name', () => {
    it.each([
      ['nothing in it yet', {}],
      ['no first name, the aircraft with other details',
        { lastname: 'Muster', aircrafts: [{ ...HBXYZ, aircraftType: 'C182' }] }],
      ['no last name, the aircraft as flown', { firstname: 'Erika', aircrafts: [HBXYZ] }],
    ])('offers to save name, phone and aircraft: %s', (label, profile) => {
      renderWith(profile);
      expect(screen.getByText('profile.saveNameAndPhonePrompt')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'common.save' })).toBeTruthy();
      expect(screen.queryByRole('link')).toBeNull();
    });

    it.each([
      ['an address that is not verified', { auth: { ...AUTH, emailVerified: false } }],
      ['the sign-in\'s address for the movement', { values: { ...VALUES, email: AUTH.email } }],
      ['another address for the movement', { values: { ...VALUES, email: 'max@example.ch' } }],
    ])('offers the same with %s', (label, options) => {
      renderWith({}, options);
      expect(screen.getByText('profile.saveNameAndPhonePrompt')).toBeTruthy();
    });

    it.each([
      ['without the central login', undefined, AUTH],
      ['where the instance takes no profile over', { ...CENTRAL_SIGN_IN, profileUrl: undefined }, AUTH],
      ['in a session without an address', CENTRAL_SIGN_IN, { ...AUTH, email: null }],
      ['in a session whose address is blank', CENTRAL_SIGN_IN, { ...AUTH, email: ' ' }],
    ])('offers to save the pilot\'s details %s', (label, config, auth) => {
      (global as any).__CENTRAL_SIGN_IN__ = config;
      renderWith({}, { auth });
      expect(screen.getByText('profile.saveDetailsPrompt')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'common.save' })).toBeTruthy();
    });

    it.each([
      ['a new aircraft', [], [addAircraft(HBXYZ)]],
      ['an aircraft with new details', [{ ...HBXYZ, aircraftType: 'C182' }], [updateAircraft(0, HBXYZ)]],
      ['an aircraft the profile has', [HBXYZ], []],
    ])('saves all the details of the movement, with %s', (label, aircrafts, aircraftActions) => {
      const details = {
        firstname: 'Max', lastname: 'Muster', email: 'max@example.ch', phone: '+41 79 123 45 67', memberNr: '42',
      };
      const { dispatched } = renderWithStore({ aircrafts }, { values: { ...VALUES, ...details } });
      fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

      expect(dispatched).toEqual([saveProfile(details), ...aircraftActions]);
      expect(screen.getByText('common.saved')).toBeTruthy();
    });

    it.each([
      ['German', de, 'Name, Telefon und Flugzeug speichern für das nächste Mal?',
        'Pilotendaten und Flugzeug speichern für das nächste Mal?'],
      ['English', en, 'Save name, phone and aircraft so they\'re prefilled next time?',
        'Save pilot info and aircraft so they\'re prefilled next time?'],
    ])('has a text of its own for both offers in %s', (language, locale: any, nameAndPhone, details) => {
      expect(locale.profile.saveNameAndPhonePrompt).toBe(nameAndPhone);
      expect(locale.profile.saveDetailsPrompt).toBe(details);
    });
  });

  // Where the instance takes no profile over, the function checks the
  // address: refused for it, all the details would be lost
  it('sends the movement\'s details, which the function takes, also with the address o\'neill@example.com', () => {
    (global as any).__CENTRAL_SIGN_IN__ = { ...CENTRAL_SIGN_IN, profileUrl: undefined };
    const details = {
      firstname: 'Erin', lastname: 'O\'Neill', email: 'o\'neill@example.com', phone: '+41 79 123 45 67', memberNr: null,
    };
    const { store } = renderWith({}, { auth: { ...AUTH, email: details.email }, values: { ...VALUES, ...details } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    expect(store.dispatch).toHaveBeenCalledWith(saveProfile(details));
    expect(profileChangesOf(details)).toEqual({ changes: details });
  });

  it('follows the profile as it changes', () => {
    const { container, setProfile } = renderWithStore(PROFILE);
    expect(screen.getByRole('button', { name: 'common.save' })).toBeTruthy();

    setProfile(LINKED);
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'common.save' })).toHaveAttribute('href', SAVE_HBXYZ_URL);
    expect(screen.queryByRole('button', { name: 'common.save' })).toBeNull();

    setProfile({ ...LINKED, aircrafts: [HBXYZ] });
    expect(container.textContent).toBe('');
  });

  it('keeps a dismissed prompt dismissed while the profile changes', () => {
    const { container, setProfile } = renderWithStore(LINKED);
    fireEvent.click(screen.getByRole('button', { name: 'dismiss' }));

    setProfile({ ...LINKED, phone: '+41 79 000 00 00' });
    expect(container.textContent).toBe('');
  });

  // The pilot app sends the profile to the instance before it shows the
  // added aircraft: read again, the profile here has it. The prompt says so
  // as after a save here: the pilot chose «Speichern» here too.
  it('reads the profile again each time the pilot comes back from the pilot app, and says when it has the aircraft', () => {
    const { container, dispatched, setProfile } = renderWithStore(LINKED);
    followLink();
    showTab('hidden');
    expect(dispatched).toEqual([]);

    // Back without having added the aircraft: still asked.
    showTab('visible');
    expect(dispatched).toEqual([loadProfile()]);
    setProfile({ ...LINKED, phone: '+41 79 000 00 00' });
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'common.save' })).toHaveAttribute('href', SAVE_HBXYZ_URL);

    showTab('hidden');
    showTab('visible');
    expect(dispatched).toEqual([loadProfile(), loadProfile()]);

    setProfile({ ...LINKED, aircrafts: [HBXYZ] });
    expect(container.textContent).toBe('common.saved');
  });

  it('keeps a dismissed prompt dismissed when the pilot comes back with the aircraft saved', () => {
    const { container, setProfile } = renderWithStore(LINKED);
    followLink();
    fireEvent.click(screen.getByRole('button', { name: 'dismiss' }));
    showTab('hidden');
    showTab('visible');
    setProfile({ ...LINKED, aircrafts: [HBXYZ] });
    expect(container.textContent).toBe('');
  });

  it('reads nothing again where the pilot did not follow the link', () => {
    const { dispatched } = renderWithStore(LINKED);
    showTab('hidden');
    showTab('visible');
    expect(dispatched).toEqual([]);
  });

  it('reads nothing again once the prompt is gone', () => {
    const { dispatched, unmount } = renderWithStore(LINKED);
    followLink();
    unmount();
    showTab('hidden');
    showTab('visible');
    expect(dispatched).toEqual([]);
  });
});
