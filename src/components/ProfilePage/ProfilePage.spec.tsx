import React from 'react';
import { renderWithTheme, screen } from '../../../test/renderWithTheme';
import { openCentralProfile } from '../../util/centralSignIn';
import ProfilePage from './ProfilePage';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../MaterialIcon', () => () => null);
jest.mock('../JumpNavigation', () => () => null);
jest.mock('../VerticalHeaderLayout', () => ({ children }: { children: React.ReactNode }) => <>{children}</>);
jest.mock('./ProfileForm', () => ({ savedCount }: { savedCount: number }) =>
  <div data-cy="profile-form" data-saved-count={savedCount}/>);
jest.mock('./AircraftList', () => () => <div data-cy="aircraft-list"/>);
jest.mock('./PasskeyManager', () => () => <div data-cy="passkey-manager"/>);
jest.mock('../../util/centralSignIn', () => ({
  openCentralProfile: jest.fn(),
}));

const EDIT_URL = 'https://app.dev.flightbox.aero/profile';

const renderPage = (profile: Record<string, unknown> | undefined, centralEditUrl: string | null, savedCount = 0) => {
  const loadProfile = jest.fn();
  const view = renderWithTheme(
    <ProfilePage
      profile={profile}
      saving={false}
      savedCount={savedCount}
      centralEditUrl={centralEditUrl}
      loadProfile={loadProfile}
      saveProfile={jest.fn()}
      addAircraft={jest.fn()}
      updateAircraft={jest.fn()}
      removeAircraft={jest.fn()}
      passkeysEnabled
      passkeys={[]}
      passkeyRegistrationSubmitting={false}
      passkeyRegistrationFailure={false}
      passkeyRemovalFailure={false}
      loadPasskeys={jest.fn()}
      registerPasskey={jest.fn()}
      removePasskey={jest.fn()}
    />
  );
  return { ...view, loadProfile };
};

describe('ProfilePage', () => {
  beforeEach(() => {
    (openCentralProfile as jest.Mock).mockClear();
  });

  it('opens the pilot app\'s profile page for a profile taken over from it', () => {
    const { container, loadProfile } = renderPage(
      { firstname: 'Erika', centralProfileSyncedAt: '2026-12-13T10:00:00.000Z' },
      EDIT_URL
    );
    expect(loadProfile).toHaveBeenCalled();
    expect(openCentralProfile).toHaveBeenCalledTimes(1);
    expect(openCentralProfile).toHaveBeenCalledWith(EDIT_URL);
    expect(container.querySelector('[data-cy="profile-form"]')).toBeNull();
    expect(container.querySelector('[data-cy="aircraft-list"]')).toBeNull();
    expect(container.querySelector('[data-cy="passkey-manager"]')).toBeNull();
    expect(screen.getByText(/profile\.loading/)).toBeTruthy();
  });

  it('shows the profile here for any other profile', () => {
    const { container } = renderPage({ firstname: 'Erika' }, null);
    expect(openCentralProfile).not.toHaveBeenCalled();
    expect(container.querySelector('[data-cy="profile-form"]')).not.toBeNull();
    expect(container.querySelector('[data-cy="aircraft-list"]')).not.toBeNull();
    expect(container.querySelector('[data-cy="passkey-manager"]')).not.toBeNull();
  });

  // ProfileForm re-initializes with the stored profile on each successful
  // save
  it('passes the count of successful saves to the form', () => {
    const { container } = renderPage({ firstname: 'Erika' }, null, 3);
    expect(container.querySelector('[data-cy="profile-form"]')!.getAttribute('data-saved-count')).toBe('3');
  });

  it('waits for the profile', () => {
    const { container } = renderPage(undefined, null);
    expect(openCentralProfile).not.toHaveBeenCalled();
    expect(container.querySelector('[data-cy="profile-form"]')).toBeNull();
    expect(screen.getByText(/profile\.loading/)).toBeTruthy();
  });
});
