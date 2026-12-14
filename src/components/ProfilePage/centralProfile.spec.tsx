import React from 'react';
import { renderWithTheme, screen } from '../../../test/renderWithTheme';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../MaterialIcon', () => () => null);

jest.mock('../../containers/AerodromeDropdownContainer', () => () => null);
jest.mock('../../containers/AircraftDropdownContainer', () => () => <div data-cy="aircraft-dropdown"/>);
jest.mock('../AircraftCategoryDropdown', () => () => null);

import ProfileForm from './ProfileForm';
import AircraftList from './AircraftList';

const EDIT_URL = 'https://app.dev.flightbox.aero/profile';

const PROFILE = {
  firstname: 'Erika',
  lastname: 'Muster',
  email: 'erika@example.ch',
  phone: '+41 79 123 45 67',
  memberNr: '42',
  centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
};

const AIRCRAFTS = [
  { immatriculation: 'HBABC', aircraftType: 'P28A', mtow: 1157, aircraftCategory: 'Flugzeug' },
];

const input = (container: HTMLElement, name: string) =>
  container.querySelector(`[data-cy="${name}"]`) as HTMLInputElement;

const renderForm = (centralEditUrl: string | null) => renderWithTheme(
  <ProfileForm profile={PROFILE} saving={false} saveProfile={jest.fn()} centralEditUrl={centralEditUrl}/>
);

const renderList = (centralEditUrl: string | null) => renderWithTheme(
  <AircraftList
    aircrafts={AIRCRAFTS}
    addAircraft={jest.fn()}
    updateAircraft={jest.fn()}
    removeAircraft={jest.fn()}
    centralEditUrl={centralEditUrl}
  />
);

describe('ProfilePage with a profile from the pilot app', () => {
  afterEach(() => {
    delete (global as any).__CONF__;
  });

  describe('ProfileForm', () => {
    it('shows name, e-mail and phone read only, with the link to change them in the app', () => {
      (global as any).__CONF__ = { memberManagement: false };
      const { container } = renderForm(EDIT_URL);
      for (const name of ['firstname', 'lastname', 'email', 'phone']) {
        expect(input(container, name)).toHaveAttribute('readonly');
      }
      expect(input(container, 'firstname').value).toBe('Erika');
      const link = container.querySelector('[data-cy="central-profile-edit"]');
      expect(link).toHaveAttribute('href', EDIT_URL);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect(screen.getByText('profile.centralProfileHint')).toBeTruthy();
      expect(screen.queryByText('profile.save')).toBeNull();
    });

    it('keeps the member number editable, with the save button', () => {
      (global as any).__CONF__ = { memberManagement: true };
      const { container } = renderForm(EDIT_URL);
      expect(input(container, 'memberNr')).not.toHaveAttribute('readonly');
      expect(input(container, 'lastname')).toHaveAttribute('readonly');
      expect(screen.getByText('profile.save')).toBeTruthy();
    });

    it('stays editable for any other profile', () => {
      (global as any).__CONF__ = { memberManagement: false };
      const { container } = renderForm(null);
      for (const name of ['firstname', 'lastname', 'email', 'phone']) {
        expect(input(container, name)).not.toHaveAttribute('readonly');
      }
      expect(container.querySelector('[data-cy="central-profile-hint"]')).toBeNull();
      expect(screen.getByText('profile.save')).toBeTruthy();
    });
  });

  describe('AircraftList', () => {
    it('lists the aircraft without adding, editing or removing, with the link to the app', () => {
      const { container } = renderList(EDIT_URL);
      expect(screen.getByText('HBABC')).toBeTruthy();
      expect(screen.getByText('P28A')).toBeTruthy();
      expect(container.querySelector('[data-cy="aircraft-dropdown"]')).toBeNull();
      expect(screen.queryByText('profile.addAircraft')).toBeNull();
      expect(screen.queryByTitle('common.edit')).toBeNull();
      expect(screen.queryByTitle('profile.removeAircraft')).toBeNull();
      screen.getByText('HBABC').click();
      expect(container.querySelector('[data-cy="aircraft-dropdown"]')).toBeNull();
      expect(container.querySelector('[data-cy="central-profile-edit"]')).toHaveAttribute('href', EDIT_URL);
    });

    it('stays editable for any other profile', () => {
      const { container } = renderList(null);
      expect(screen.getByText('profile.addAircraft')).toBeTruthy();
      expect(screen.getByTitle('common.edit')).toBeTruthy();
      expect(screen.getByTitle('profile.removeAircraft')).toBeTruthy();
      expect(container.querySelector('[data-cy="central-profile-hint"]')).toBeNull();
    });
  });
});
