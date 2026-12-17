import React from 'react';
import { fireEvent, renderWithTheme, withTheme } from '../../../test/renderWithTheme';
import ProfileForm from './ProfileForm';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../MaterialIcon', () => () => null);

// The phone field's own component is not what these tests are about
jest.mock('../wizards/renderField', () => ({
  ...jest.requireActual('../wizards/renderField'),
  renderPhoneField: ({ input }: any) => <input data-cy={input.name} {...input}/>,
}));

const HBKOF = { immatriculation: 'HBKOF', aircraftType: 'C172', mtow: 1000, aircraftCategory: 'Flugzeug' };

// Each answer of the API is a new object, its aircraft a new list
// (profile/migration migrateProfile)
const answer = (fields: Record<string, unknown> = {}) => ({
  firstname: 'Hans',
  lastname: 'Meier',
  aircrafts: [{ ...HBKOF }],
  ...fields,
});

const field = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLInputElement>(`input[data-cy="${name}"]`)!;

const form = (profile: Record<string, unknown>, savedCount = 0) =>
  <ProfileForm profile={profile} saving={false} savedCount={savedCount} saveProfile={jest.fn()}/>;

const saveButton = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>('button[data-cy="profile-save"]')!;

describe('ProfileForm', () => {
  beforeEach(() => {
    (global as any).__CONF__ = {};
  });

  afterEach(() => {
    delete (global as any).__CONF__;
  });

  it('shows the profile', () => {
    const { container } = renderWithTheme(form(answer()));

    expect(field(container, 'firstname').value).toBe('Hans');
    expect(field(container, 'lastname').value).toBe('Meier');
  });

  // The profile is loaded at sign-in and again when the page mounts; the
  // second answer, equal but a new object, must not take away what the
  // pilot typed meanwhile.
  it('keeps what was typed when an equal profile arrives again', () => {
    const { container, rerender } = renderWithTheme(form(answer()));

    fireEvent.change(field(container, 'phone'), { target: { value: '079 123 45 67' } });
    fireEvent.change(field(container, 'firstname'), { target: { value: 'Hansi' } });
    rerender(withTheme(form(answer())));

    expect(field(container, 'phone').value).toBe('079 123 45 67');
    expect(field(container, 'firstname').value).toBe('Hansi');
  });

  // e.g. the answer of a save: the form shows what is stored now
  it('takes a changed profile over', () => {
    const { container, rerender } = renderWithTheme(form(answer()));

    fireEvent.change(field(container, 'firstname'), { target: { value: 'Hansi' } });
    rerender(withTheme(form(answer({ firstname: 'Hansi', phone: '079 123 45 67' }))));

    expect(field(container, 'firstname').value).toBe('Hansi');
    expect(field(container, 'phone').value).toBe('079 123 45 67');
  });

  // The server trims the texts: 'Hans ' saved over 'Hans' answers a profile
  // equal to the loaded one, which alone would not re-initialize the form
  // and leave it dirty, with an enabled save button. A successful save
  // (state.profile.savedCount) re-initializes it with the answer.
  it('shows the stored values after a save whose answer equals the loaded profile', () => {
    const { container, rerender } = renderWithTheme(form(answer()));

    fireEvent.change(field(container, 'firstname'), { target: { value: 'Hans ' } });
    expect(saveButton(container).disabled).toBe(false);
    rerender(withTheme(form(answer(), 1)));

    expect(field(container, 'firstname').value).toBe('Hans');
    expect(saveButton(container).disabled).toBe(true);
  });

  it('shows the stored values after a save into an empty field that stored nothing', () => {
    const { container, rerender } = renderWithTheme(form(answer()));

    fireEvent.change(field(container, 'phone'), { target: { value: ' ' } });
    expect(saveButton(container).disabled).toBe(false);
    rerender(withTheme(form(answer(), 1)));

    expect(field(container, 'phone').value).toBe('');
    expect(saveButton(container).disabled).toBe(true);
  });

  // A failed save (no new savedCount) keeps what was typed, to try again
  it('keeps what was typed when a save fails', () => {
    const { container, rerender } = renderWithTheme(form(answer(), 1));

    fireEvent.change(field(container, 'firstname'), { target: { value: 'Hans ' } });
    rerender(withTheme(form(answer(), 1)));

    expect(field(container, 'firstname').value).toBe('Hans ');
    expect(saveButton(container).disabled).toBe(false);
  });

  it('takes a profile with other aircraft over', () => {
    const { container, rerender } = renderWithTheme(form(answer()));

    fireEvent.change(field(container, 'firstname'), { target: { value: 'Hansi' } });
    rerender(withTheme(form(answer({ aircrafts: [] }))));

    expect(field(container, 'firstname').value).toBe('Hans');
  });
});
