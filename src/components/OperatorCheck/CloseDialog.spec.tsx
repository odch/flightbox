import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent} from '../../../test/renderWithTheme';
import CloseDialog, {toPayload, validate} from './CloseDialog';

const t = (key: string) => key;

const reasonLabels = () => {
  const container = document.querySelector('[data-cy^="operator-check-close-reason-"]')?.parentElement;
  return container ? Array.from(container.querySelectorAll('button')).map(button => button.textContent) : [];
};

describe('OperatorCheck', () => {
  describe('CloseDialog', () => {
    it('offers the reasons of the chosen resolution', () => {
      renderWithTheme(<CloseDialog onConfirm={jest.fn()} onCancel={jest.fn()}/>);
      expect(reasonLabels()).toEqual([]);

      fireEvent.click(screen.getByText('Kein Eintrag nötig'));
      expect(reasonLabels()).toEqual(['Rettung/Polizei', 'Befreit', 'Anderer Grund']);

      fireEvent.click(screen.getByText('Fehlalarm'));
      expect(reasonLabels()).toEqual([
        'Falsches Flugzeug',
        'Keine Bewegung (z. B. Überflug)',
        'Doppelt erkannt',
        'Anderer Grund',
      ]);
    });

    it('names the resolution and reason groups', () => {
      renderWithTheme(<CloseDialog onConfirm={jest.fn()} onCancel={jest.fn()}/>);
      expect(screen.getByRole('group', {name: 'Ergebnis'})).toHaveTextContent('Fehlalarm');
      fireEvent.click(screen.getByText('Fehlalarm'));
      expect(screen.getByRole('group', {name: 'Grund'})).toHaveTextContent('Doppelt erkannt');
    });

    it('submits resolution, reason and note', () => {
      const onConfirm = jest.fn();
      renderWithTheme(<CloseDialog onConfirm={onConfirm} onCancel={jest.fn()}/>);

      const confirm = screen.getByRole('button', {name: /^done Schliessen$/});
      expect(confirm).toBeDisabled();

      fireEvent.click(screen.getByText('Fehlalarm'));
      fireEvent.click(screen.getByText('Doppelt erkannt'));
      fireEvent.change(screen.getByLabelText('Notiz'), {target: {value: ' gleiche Landung '}});
      expect(confirm).not.toBeDisabled();
      fireEvent.click(confirm);

      expect(onConfirm).toHaveBeenCalledWith({
        action: 'close',
        resolution: 'false_alarm',
        reason: 'duplicate',
        note: 'gleiche Landung',
      });
    });

    it('requires a note for "Anderer Grund"', () => {
      const onConfirm = jest.fn();
      renderWithTheme(<CloseDialog onConfirm={onConfirm} onCancel={jest.fn()}/>);

      fireEvent.click(screen.getByText('Kein Eintrag nötig'));
      fireEvent.click(screen.getByText('Anderer Grund'));
      fireEvent.click(screen.getByRole('button', {name: /^done Schliessen$/}));

      expect(onConfirm).not.toHaveBeenCalled();
      expect(screen.getByText('Bitte eine Notiz erfassen.')).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('Notiz'), {target: {value: 'Werkflug'}});
      fireEvent.click(screen.getByRole('button', {name: /^done Schliessen$/}));
      expect(onConfirm).toHaveBeenCalledWith({
        action: 'close',
        resolution: 'not_required',
        reason: 'other',
        note: 'Werkflug',
      });
    });

    it('clears the reason when the resolution changes', () => {
      renderWithTheme(<CloseDialog onConfirm={jest.fn()} onCancel={jest.fn()}/>);
      fireEvent.click(screen.getByText('Kein Eintrag nötig'));
      fireEvent.click(screen.getByText('Befreit'));
      fireEvent.click(screen.getByText('Fehlalarm'));
      expect(screen.getByRole('button', {name: /^done Schliessen$/})).toBeDisabled();
    });

    it('cancels', () => {
      const onCancel = jest.fn();
      renderWithTheme(<CloseDialog onConfirm={jest.fn()} onCancel={onCancel}/>);
      fireEvent.click(screen.getByRole('button', {name: 'Abbrechen'}));
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    describe('validate', () => {
      it('rejects reasons that do not belong to the resolution', () => {
        expect(validate({resolution: 'not_required', reason: 'duplicate'}, t)).toEqual({reason: 'required'});
        expect(validate({}, t)).toEqual({resolution: 'required', reason: 'required'});
        expect(validate({resolution: 'false_alarm', reason: 'other', note: ' '}, t))
          .toEqual({note: 'operatorCheck.close.noteRequired'});
        expect(validate({resolution: 'false_alarm', reason: 'wrong_aircraft'}, t)).toEqual({});
      });

      it('builds the payload without an empty note', () => {
        expect(toPayload({resolution: 'not_required', reason: 'exempt', note: '  '}))
          .toEqual({action: 'close', resolution: 'not_required', reason: 'exempt'});
      });
    });
  });
});
