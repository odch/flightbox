import React from 'react';
import { Provider } from 'react-redux';
import { renderWithTheme, screen } from '../../../test/renderWithTheme';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

jest.mock('../MaterialIcon', () => () => null);

import SaveProfilePrompt from './SaveProfilePrompt';

const CENTRAL_SIGN_IN = {
  issuer: 'https://app.dev.flightbox.aero',
  jwksUri: 'https://app.dev.flightbox.aero/oidc/jwks',
  clientId: 'flightbox-web-lsze-test',
  redirectUri: 'https://lsze-test.web.app/central-sign-in',
  profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile',
};

const stateWith = (profile: Record<string, unknown>) => ({
  auth: { data: { uid: 'u1', email: 'erika@example.ch', guest: false, kiosk: false } },
  profile: { profile },
  ui: { wizard: { values: { immatriculation: 'HBXYZ', aircraftType: 'C172', mtow: 1043 } } },
});

const renderWith = (profile: Record<string, unknown>) => {
  const state = stateWith(profile);
  const store = { getState: () => state, subscribe: () => () => undefined, dispatch: jest.fn() };
  return renderWithTheme(<Provider store={store as any}><SaveProfilePrompt/></Provider>);
};

const PROFILE = { firstname: 'Erika', lastname: 'Muster', aircrafts: [{ immatriculation: 'HBABC' }] };

describe('SaveProfilePrompt', () => {
  beforeEach(() => {
    (global as any).__CONF__ = { profileEnabled: true };
    (global as any).__CENTRAL_SIGN_IN__ = CENTRAL_SIGN_IN;
  });

  afterEach(() => {
    delete (global as any).__CONF__;
    delete (global as any).__CENTRAL_SIGN_IN__;
  });

  it('offers to save a new aircraft to the profile', () => {
    renderWith(PROFILE);
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
  });

  it('asks nothing where the profile comes from the pilot app', () => {
    const { container } = renderWith({ ...PROFILE, centralProfileSyncedAt: '2026-12-13T10:00:00.000Z' });
    expect(container.textContent).toBe('');
  });

  it('asks as before where the instance takes no profile over', () => {
    (global as any).__CENTRAL_SIGN_IN__ = { ...CENTRAL_SIGN_IN, profileUrl: undefined };
    renderWith({ ...PROFILE, centralProfileSyncedAt: '2026-12-13T10:00:00.000Z' });
    expect(screen.getByText('profile.saveAircraftPrompt')).toBeTruthy();
  });
});
