import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent, within} from '../../../test/renderWithTheme';
import RowList from './RowList';
import {rowsBySection} from './sections';
import {rows} from '../../modules/movementDetections/testFixtures';

const callbacks = () => ({
  onRecord: jest.fn(),
  onEdit: jest.fn(),
  onLink: jest.fn(),
  onContact: jest.fn(),
  onClose: jest.fn(),
  onReopen: jest.fn(),
  onUnlink: jest.fn(),
  onLoadPilots: jest.fn(),
});

describe('OperatorCheck', () => {
  describe('RowList', () => {
    it('renders the column headers and one row per entry', () => {
      renderWithTheme(
        <RowList entries={rowsBySection(rows).todo} pendingActions={{}} pilots={{}} {...callbacks()}/>
      );
      expect(screen.getAllByRole('columnheader').map(th => th.textContent)).toEqual([
        'Zeit', 'Flugzeug', 'Erkannt', 'In Flightbox', '',
      ]);
      expect(screen.getByRole('columnheader', {name: 'Aktionen'})).toBeInTheDocument();
      expect(screen.getAllByTestId('operator-check-row')).toHaveLength(4);
    });

    it('passes the row id to the callbacks and the pending state per row', () => {
      const cb = callbacks();
      renderWithTheme(
        <RowList
          entries={rowsBySection(rows).todo}
          pendingActions={{'adsb_icao_3c0001_L_29712600,adsb_icao_3c0001_L_29712610': true}}
          pilots={{}}
          {...cb}
        />
      );
      const [first, , third] = screen.getAllByTestId('operator-check-row');
      fireEvent.click(within(first).getByRole('button', {name: /Erfassen/}));
      expect(cb.onRecord).toHaveBeenCalledWith('d_adsb_icao_4b1a2c_T_29712345');
      fireEvent.click(within(first).getByRole('button', {name: 'Weitere Aktionen'}));
      fireEvent.click(within(first).getByRole('button', {name: /Schliessen/}));
      expect(cb.onClose).toHaveBeenCalledWith('d_adsb_icao_4b1a2c_T_29712345');
      expect(within(third).getByRole('button', {name: /Bearbeiten/})).toBeDisabled();
    });
  });
});
