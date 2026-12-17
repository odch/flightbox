import React from 'react';
import { fireEvent } from '@testing-library/react';
import { renderWithTheme } from '../../../test/renderWithTheme';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import MovementDeleteConfirmationDialog from './MovementDeleteConfirmationDialog';

const ITEM = {
  key: 'movement-key',
  type: 'departure',
  immatriculation: 'HBKOF',
  lastname: 'Muster',
  date: '2026-06-16',
  time: '12:00',
};

const renderDialog = (props: any = {}) => {
  const confirm = jest.fn();
  const hide = jest.fn();
  const rendered = renderWithTheme(
    <MovementDeleteConfirmationDialog item={ITEM} confirm={confirm} hide={hide} {...props} />
  );
  return { ...rendered, confirm, hide };
};

const byCy = (container: HTMLElement, name: string) =>
  container.querySelector(`[data-cy="${name}"]`) as HTMLElement | null;

describe('<MovementDeleteConfirmationDialog>', () => {
  it('shows the question and the data of the movement', () => {
    const { container } = renderDialog();

    expect(container.textContent).toContain('movement.deleteConfirm.question');
    expect(container.textContent).toContain('movement.deleteConfirm.immatriculation HBKOF');
    expect(container.textContent).toContain('movement.deleteConfirm.pilot Muster');
    expect(container.textContent).toContain('movement.deleteConfirm.date 16.06.2026');
    expect(container.textContent).toContain('movement.deleteConfirm.time 12:00');
  });

  it('confirms the delete with type, key and hide, and does not hide by itself', () => {
    const { container, confirm, hide } = renderDialog();

    fireEvent.click(byCy(container, 'delete-confirm')!);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith('departure', 'movement-key', hide);
    expect(hide).not.toHaveBeenCalled();
  });

  it('hides with the cancel button', () => {
    const { container, confirm, hide } = renderDialog();

    const cancel = byCy(container, 'delete-cancel');
    expect(cancel).not.toBeNull();
    fireEvent.click(cancel!);

    expect(hide).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('shows no failure while there is none', () => {
    const { container } = renderDialog();

    expect(byCy(container, 'delete-error')).toBeNull();
    expect(container.textContent).not.toContain('movement.deleteConfirm.locked');
    expect(container.textContent).not.toContain('movement.deleteConfirm.failed');
  });

  it('shows no failure for a null failure', () => {
    const { container } = renderDialog({ failure: null });

    expect(byCy(container, 'delete-error')).toBeNull();
  });

  it.each([
    ['locked', 'movement.deleteConfirm.locked'],
    ['failed', 'movement.deleteConfirm.failed'],
  ])('shows the failure %s and keeps both buttons', (failure, text) => {
    const { container } = renderDialog({ failure });

    const message = byCy(container, 'delete-error');
    expect(message).not.toBeNull();
    expect(message!.textContent).toBe(text);
    // Which failure it is, independent of the language (Cypress checks it)
    expect(message!.getAttribute('data-failure')).toBe(failure);
    expect(byCy(container, 'delete-confirm')).not.toBeNull();
    expect(byCy(container, 'delete-cancel')).not.toBeNull();
  });

  // A delete through the API can take seconds (cold start): while it runs
  // the confirm button shows a spinner and takes no second click, so no
  // second DELETE goes out. Closing the dialog stays possible.
  describe('while the delete runs', () => {
    it('disables the confirm button and shows a spinner instead of its icon', () => {
      const { container, confirm } = renderDialog({ deleting: true });

      const confirmButton = byCy(container, 'delete-confirm') as HTMLButtonElement;
      expect(confirmButton.disabled).toBe(true);
      expect(confirmButton.innerHTML).toContain('sync');
      expect(confirmButton.innerHTML).not.toContain('>delete<');

      fireEvent.click(confirmButton);
      expect(confirm).not.toHaveBeenCalled();
    });

    it('keeps the cancel button', () => {
      const { container, hide } = renderDialog({ deleting: true });

      const cancel = byCy(container, 'delete-cancel') as HTMLButtonElement;
      expect(cancel.disabled).toBe(false);
      fireEvent.click(cancel);
      expect(hide).toHaveBeenCalledTimes(1);
    });

    it('enables the confirm button with its icon otherwise', () => {
      const { container } = renderDialog({ deleting: false });

      const confirmButton = byCy(container, 'delete-confirm') as HTMLButtonElement;
      expect(confirmButton.disabled).toBe(false);
      expect(confirmButton.innerHTML).not.toContain('sync');
    });
  });

  it('shows the failure above the buttons', () => {
    const { container } = renderDialog({ failure: 'locked' });

    const message = byCy(container, 'delete-error')!;
    const confirmButton = byCy(container, 'delete-confirm')!;
    // DOCUMENT_POSITION_FOLLOWING: the button comes after the message
    expect(message.compareDocumentPosition(confirmButton) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
  });
});
