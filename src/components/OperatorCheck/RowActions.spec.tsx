import React from 'react';
import '../../i18n';
import {renderWithTheme, screen} from '../../../test/renderWithTheme';
import RowActions, {availableActions} from './RowActions';
import {rows} from '../../modules/movementDetections/testFixtures';

describe('OperatorCheck', () => {
  describe('RowActions', () => {
    it.each([
      ['d_adsb_icao_4b1a2c_T_29712345', ['record', 'link', 'contact', 'close']],
      ['d_adsb_icao_4b0001_L_29712400', ['record', 'link', 'contact', 'close']],
      ['d_ogn_flarm_abcdef_G_29712500', ['record', 'link', 'contact', 'close']],
      ['c_arrival_-Narr1', ['edit', 'link', 'contact', 'close']],
      ['t_HBTOW', ['record', 'contact', 'close']],
      ['x_ogn_flarm_dd0002_L_29712800', ['reopen']],
      ['d_adsb_icao_4b0003_T_29712900', ['reopen']],
      ['m_departure_-Ndep2', ['unlink']],
      ['t_HBTOW2', ['edit']],
      ['n_arrival_-Narr4', []],
      ['s_adsb_icao_4b0005_L_29713100', []],
    ])('offers the actions of row %s', (rowId, expected) => {
      expect(availableActions(rows[rowId])).toEqual(expected);
    });

    it('offers no link on a count_differs tow plane row', () => {
      const row = {...rows.t_HBTOW, kind: 'count_differs' as const, movements: rows.t_HBTOW2.movements, prefill: undefined};
      expect(availableActions(row)).toEqual(['edit', 'contact', 'close']);
    });

    it('offers no actions on a row without detections', () => {
      expect(availableActions({...rows['d_adsb_icao_4b1a2c_T_29712345'], detectionIds: undefined})).toEqual([]);
      expect(availableActions({...rows['m_departure_-Ndep2'], detectionIds: undefined})).toEqual([]);
    });

    it('renders nothing without actions', () => {
      const {container} = renderWithTheme(
        <RowActions
          row={rows['n_arrival_-Narr4']}
          pending={false}
          onRecord={jest.fn()}
          onEdit={jest.fn()}
          onLink={jest.fn()}
          onContact={jest.fn()}
          onClose={jest.fn()}
          onReopen={jest.fn()}
          onUnlink={jest.fn()}
        />
      );
      expect(container).toBeEmptyDOMElement();
      expect(screen.queryAllByRole('button')).toHaveLength(0);
    });
  });
});
