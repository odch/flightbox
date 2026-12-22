import React from 'react';
import { createMemoryHistory } from 'history';
import { unstable_HistoryRouter as HistoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { act, render, renderWithTheme, screen } from '../../../test/renderWithTheme';
import { askForCentralProfile, openCentralProfile, shouldAskForCentralProfile } from '../../util/centralSignIn';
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
  ...jest.requireActual('../../util/centralSignIn'),
  openCentralProfile: jest.fn(),
  shouldAskForCentralProfile: jest.fn(),
  askForCentralProfile: jest.fn(),
}));

const EDIT_URL = 'https://app.dev.flightbox.aero/profile';

const pageWith = (props: Partial<React.ComponentProps<typeof ProfilePage>>) => (
  <ProfilePage
    profile={undefined}
    saving={false}
    savedCount={0}
    loadProfile={jest.fn()}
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
    {...props}
  />
);

const renderPage = (profile: Record<string, unknown> | undefined, centralEditUrl: string | null, savedCount = 0) => {
  const loadProfile = jest.fn();
  const view = renderWithTheme(pageWith({ profile, centralEditUrl, savedCount, loadProfile }));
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

  // An empty profile here: the pilot app's first, before the form. What the
  // pilot sees of it: src/containers/centralProfileFlow.spec.tsx
  describe('opened by the pilot from another page', () => {
    const EMPTY = { aircrafts: [] };
    const theme: any = { colors: { main: '#003863', background: '#fafafa', danger: '#e00f00' } };
    const form = (container: HTMLElement) => container.querySelector('[data-cy="profile-form"]');

    const openPage = async (props: object) => {
      const history = createMemoryHistory();
      history.push('/profile');
      const view = render(
        <ThemeProvider theme={theme}>
          <HistoryRouter history={history as any}>{pageWith({ profile: EMPTY, ...props })}</HistoryRouter>
        </ThemeProvider>
      );
      await act(async () => undefined);
      return view;
    };

    beforeEach(() => {
      (shouldAskForCentralProfile as jest.Mock).mockReset().mockReturnValue(true);
      (askForCentralProfile as jest.Mock).mockReset().mockReturnValue(new Promise(() => undefined));
    });

    it('asks for the pilot app\'s profile where it is wanted, and shows no form meanwhile', async () => {
      const { container } = await openPage({ centralProfileWanted: true });
      expect(askForCentralProfile).toHaveBeenCalledTimes(1);
      expect(form(container)).toBeNull();
      expect(screen.getByText(/profile\.loading/)).toBeTruthy();
    });

    it('shows the form, and logs it, when that fails', async () => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      (askForCentralProfile as jest.Mock).mockRejectedValue(new Error('QuotaExceededError'));
      const { container } = await openPage({ centralProfileWanted: true });
      const logged = log.mock.calls.length;
      log.mockRestore();
      expect(form(container)).not.toBeNull();
      expect(logged).toBeGreaterThan(0);
    });

    it('asks for nothing unless it is told to', async () => {
      const { container } = await openPage({});
      expect(askForCentralProfile).not.toHaveBeenCalled();
      expect(form(container)).not.toBeNull();
    });
  });
});
