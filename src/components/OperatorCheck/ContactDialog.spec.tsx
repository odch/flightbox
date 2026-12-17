import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent} from '../../../test/renderWithTheme';
import ContactDialog from './ContactDialog';

describe('OperatorCheck', () => {
  describe('ContactDialog', () => {
    it('submits the note', () => {
      const onConfirm = jest.fn();
      renderWithTheme(<ContactDialog onConfirm={onConfirm} onCancel={jest.fn()}/>);

      expect(screen.getByText('Pilot kontaktiert')).toBeInTheDocument();
      const note = screen.getByLabelText('Notiz');
      expect(note).toHaveAttribute('maxLength', '1000');
      fireEvent.change(note, {target: {value: ' Pilot angerufen '}});
      fireEvent.click(screen.getByRole('button', {name: /Speichern/}));

      expect(onConfirm).toHaveBeenCalledWith({action: 'contact', note: 'Pilot angerufen'});
    });

    it('submits without a note', () => {
      const onConfirm = jest.fn();
      renderWithTheme(<ContactDialog onConfirm={onConfirm} onCancel={jest.fn()}/>);
      fireEvent.click(screen.getByRole('button', {name: /Speichern/}));
      expect(onConfirm).toHaveBeenCalledWith({action: 'contact'});
    });

    it('cancels', () => {
      const onCancel = jest.fn();
      const onConfirm = jest.fn();
      renderWithTheme(<ContactDialog onConfirm={onConfirm} onCancel={onCancel}/>);
      fireEvent.click(screen.getByRole('button', {name: 'Abbrechen'}));
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onConfirm).not.toHaveBeenCalled();
    });
  });
});
