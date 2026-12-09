import React from 'react';
import '../../i18n';
import {renderWithTheme, screen} from '../../../test/renderWithTheme';
import PilotHints from './PilotHints';

describe('OperatorCheck', () => {
  describe('PilotHints', () => {
    it('shows loading', () => {
      renderWithTheme(<PilotHints entry={{loading: true}}/>);
      expect(screen.getByText('Wird geladen ...')).toBeInTheDocument();
    });

    it('shows loading before the first load', () => {
      renderWithTheme(<PilotHints entry={undefined}/>);
      expect(screen.getByText('Wird geladen ...')).toBeInTheDocument();
    });

    it('shows that there are no earlier movements', () => {
      renderWithTheme(<PilotHints entry={{loading: false, data: []}}/>);
      expect(screen.getByText('Keine früheren Bewegungen mit dieser Immatrikulation.')).toBeInTheDocument();
    });

    it('shows an error', () => {
      renderWithTheme(<PilotHints entry={{loading: false, error: true}}/>);
      expect(screen.getByRole('alert')).toHaveTextContent('Piloten konnten nicht geladen werden.');
    });

    it('lists names, emails and dates, never phone numbers', () => {
      const data: any[] = [
        {firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch', lastDate: '2026-07-10', phone: '+41000000000'},
        {firstname: 'Max', lastname: 'Beispiel', lastDate: '2026-07-05'},
        {email: 'only@example.ch', lastDate: '2026-07-01'},
      ];
      renderWithTheme(<PilotHints entry={{loading: false, data}}/>);

      const items = screen.getAllByRole('listitem').map(item => item.textContent);
      expect(items).toEqual([
        'Erika Muster · pilot@example.ch · zuletzt 10.07.2026',
        'Max Beispiel · zuletzt 05.07.2026',
        'only@example.ch · zuletzt 01.07.2026',
      ]);
      expect(screen.getByTestId('operator-check-pilots')).not.toHaveTextContent('+41');
    });
  });
});
