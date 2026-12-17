import React from 'react';
import { fireEvent, renderWithTheme } from '../../../test/renderWithTheme';
import AircraftList from './AircraftList';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../MaterialIcon', () => () => null);

// The two dropdowns are containers that need the store; the plain input
// fields are rendered by the real renderInputField.
jest.mock('../wizards/renderField', () => ({
  ...jest.requireActual('../wizards/renderField'),
  renderAircraftDropdown: ({ input }: any) => <input data-cy={input.name} readOnly/>,
  renderAircraftCategoryDropdown: ({ input }: any) => <input data-cy={input.name} readOnly/>,
}));

const C172 = { immatriculation: 'HBKOF', aircraftType: 'C172', mtow: 1000, aircraftCategory: 'Flugzeug' };

const renderList = (aircrafts = [C172]) => renderWithTheme(
  <AircraftList
    aircrafts={aircrafts}
    addAircraft={jest.fn()}
    updateAircraft={jest.fn()}
    removeAircraft={jest.fn()}
  />
);

const inputsOf = (container: HTMLElement, name: string) =>
  Array.from(container.querySelectorAll<HTMLInputElement>(`input[data-cy="${name}"]`));

describe('AircraftList', () => {
  // The server refuses an aircraftType above 20 characters
  it('limits the type in the add form to 20 characters', () => {
    const { container } = renderList([]);

    const types = inputsOf(container, 'aircraftType');
    expect(types).toHaveLength(1);
    expect(types[0].getAttribute('maxlength')).toBe('20');
    expect(types[0].maxLength).toBe(20);
  });

  it('limits the type in the edit form to 20 characters', () => {
    const { container, getByTitle } = renderList();
    expect(inputsOf(container, 'aircraftType')).toHaveLength(1);

    fireEvent.click(getByTitle('common.edit'));

    const types = inputsOf(container, 'aircraftType');
    expect(types).toHaveLength(2);
    const editType = types[1];
    expect(editType.value).toBe('C172');
    expect(editType.getAttribute('maxlength')).toBe('20');
  });

  // The data-cy hooks for the end-to-end tests
  it('marks the add form, the items and their actions for the end-to-end tests', () => {
    const { container, getByTitle } = renderList();

    const addForm = container.querySelector('[data-cy="profile-aircraft-add"]');
    expect(addForm).not.toBeNull();
    expect(addForm!.querySelector('[data-cy="profile-aircraft-add-button"]')).not.toBeNull();

    const item = container.querySelector('[data-cy="profile-aircraft-HBKOF"]');
    expect(item).not.toBeNull();
    expect(item!.querySelector('[data-cy="profile-aircraft-edit"]')).toBe(getByTitle('common.edit'));
    expect(item!.querySelector('[data-cy="profile-aircraft-remove"]'))
      .toBe(getByTitle('profile.removeAircraft'));
    expect(container.querySelector('[data-cy="profile-aircraft-edit-form"]')).toBeNull();

    fireEvent.click(getByTitle('common.edit'));

    const editForm = item!.querySelector('[data-cy="profile-aircraft-edit-form"]');
    expect(editForm).not.toBeNull();
    expect(editForm!.querySelector('[data-cy="profile-aircraft-save"]')).not.toBeNull();
  });

  it('sets no length limit on the other input fields', () => {
    const { container, getByTitle } = renderList();
    fireEvent.click(getByTitle('common.edit'));

    const mtows = inputsOf(container, 'mtow');
    expect(mtows).toHaveLength(2);
    mtows.forEach(mtow => expect(mtow.hasAttribute('maxlength')).toBe(false));
  });
});
