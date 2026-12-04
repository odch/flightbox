import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent} from '../../../test/renderWithTheme';
import PassengerCountConfirmationDialog from './PassengerCountConfirmationDialog';

describe('PassengerCountConfirmationDialog', () => {
  const renderDialog = (passengerCount: unknown) => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    renderWithTheme(
      <PassengerCountConfirmationDialog
        formValues={{immatriculation: 'HBKOF', passengerCount}}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
    return {onConfirm, onCancel};
  };

  it('names the count entered and asks whether it is right', () => {
    renderDialog(22);

    expect(screen.getByText('Anzahl Passagiere prüfen')).toBeInTheDocument();
    expect(screen.getByText('Sie haben 22 Passagiere eingegeben. Stimmt das?')).toBeInTheDocument();
  });

  it('names a single passenger in the singular', () => {
    renderDialog(1);

    expect(screen.getByText('Sie haben 1 Passagier eingegeben. Stimmt das?')).toBeInTheDocument();
  });

  it('takes a count as a string of digits', () => {
    renderDialog('22');

    expect(screen.getByText('Sie haben 22 Passagiere eingegeben. Stimmt das?')).toBeInTheDocument();
  });

  it('confirms the count', () => {
    const {onConfirm, onCancel} = renderDialog(22);

    fireEvent.click(screen.getByText('Ja, stimmt'));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('goes back to change the entry', () => {
    const {onConfirm, onCancel} = renderDialog(22);

    fireEvent.click(screen.getByText('Eingabe ändern'));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
