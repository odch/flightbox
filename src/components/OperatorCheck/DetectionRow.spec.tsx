import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent} from '../../../test/renderWithTheme';
import DetectionRow from './DetectionRow';
import {rows} from '../../modules/movementDetections/testFixtures';
import {MatchRow} from '../../modules/movementDetections/types';

const handlers = () => ({
  onRecord: jest.fn(),
  onEdit: jest.fn(),
  onLink: jest.fn(),
  onContact: jest.fn(),
  onClose: jest.fn(),
  onReopen: jest.fn(),
  onUnlink: jest.fn(),
  onLoadPilots: jest.fn(),
});

const renderRow = (row: MatchRow, extra: any = {}) => {
  const h = handlers();
  const utils = renderWithTheme(
    <table>
      <tbody>
        <DetectionRow row={row} pending={false} {...h} {...extra}/>
      </tbody>
    </table>
  );
  return {...utils, h};
};

// All actions but the main one are in the menu
const openMenu = () => fireEvent.click(screen.getByRole('button', {name: 'Weitere Aktionen'}));

// The cells of the two sides
const detected = () => screen.getAllByRole('cell')[2];
const recorded = () => screen.getAllByRole('cell')[3];

const buttonNames = () => screen.queryAllByRole('button').map(button => button.textContent);

describe('OperatorCheck', () => {
  describe('DetectionRow', () => {
    beforeEach(() => {
      (global as any).__CONF__ = {
        aerodrome: {
          departureRoutes: {0: {name: 'N', label: 'Nord'}, 1: {name: 'W', label: 'West'}},
          arrivalRoutes: {0: {name: 'N', label: 'Nord'}, 1: {name: 'O', label: 'Ost'}},
        },
      };
    });

    afterEach(() => {
      delete (global as any).__CONF__;
    });

    it('renders a missing open row with its columns and actions', () => {
      const {h} = renderRow(rows['d_adsb_icao_4b1a2c_T_29712345']);

      const row = screen.getByTestId('operator-check-row');
      expect(row).toHaveTextContent('Abflug');
      expect(row).toHaveTextContent('HBXYZ');
      expect(row).toHaveTextContent('C172');
      expect(row).toHaveTextContent('09:00');
      expect(row).toHaveTextContent('30');
      expect(row).toHaveTextContent('West');
      expect(row).toHaveTextContent('ADS-B');
      expect(detected()).toHaveTextContent('AbflugPiste 30 · WestADS-B');
      expect(recorded()).toHaveTextContent('Fehlt');

      fireEvent.click(screen.getByRole('button', {name: /Erfassen/}));
      expect(h.onRecord).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', {name: /Erfassen/})).toHaveAttribute('data-cy', 'operator-check-record');
      expect(buttonNames()).toHaveLength(2);

      ([
        [/Verknüpfen/, 'operator-check-link', h.onLink],
        [/Pilot kontaktiert/, 'operator-check-contact', h.onContact],
        [/Schliessen/, 'operator-check-close', h.onClose],
      ] as Array<[RegExp, string, jest.Mock]>).forEach(([name, dataCy, handler]) => {
        openMenu();
        const button = screen.getByRole('button', {name});
        expect(button).toHaveAttribute('data-cy', dataCy);
        fireEvent.click(button);
        expect(handler).toHaveBeenCalledTimes(1);
        // An action closes the menu
        expect(screen.queryByRole('button', {name})).toBeNull();
      });
    });

    it('closes the menu with a click elsewhere or Escape', () => {
      renderRow(rows['d_adsb_icao_4b1a2c_T_29712345']);
      const toggle = screen.getByRole('button', {name: 'Weitere Aktionen'});
      expect(toggle).toHaveAttribute('aria-expanded', 'false');

      openMenu();
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      fireEvent.mouseDown(screen.getByRole('button', {name: /Schliessen/}));
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      fireEvent.mouseDown(document.body);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');

      openMenu();
      fireEvent.keyDown(document, {key: 'Escape'});
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).toHaveFocus();
    });

    it('loads the recent pilots when the hint is opened', () => {
      const {h} = renderRow(rows['d_adsb_icao_4b1a2c_T_29712345']);
      openMenu();
      fireEvent.click(screen.getByRole('button', {name: /Letzte Piloten/}));
      expect(h.onLoadPilots).toHaveBeenCalledWith('HBXYZ');
      expect(screen.getByText('Wird geladen ...')).toBeInTheDocument();

      openMenu();
      fireEvent.click(screen.getByRole('button', {name: /Letzte Piloten/}));
      expect(screen.queryByText('Wird geladen ...')).toBeNull();
    });

    it('exposes the expanded state of the pilot hints', () => {
      renderRow(rows['d_adsb_icao_4b1a2c_T_29712345']);
      openMenu();
      const item = screen.getByRole('button', {name: /Letzte Piloten/});
      expect(item).toHaveAttribute('aria-expanded', 'false');
      const controls = item.getAttribute('aria-controls');
      expect(controls).toBeTruthy();
      fireEvent.click(item);
      openMenu();
      expect(screen.getByRole('button', {name: /Letzte Piloten/})).toHaveAttribute('aria-expanded', 'true');
      expect(document.getElementById(controls!)).toHaveTextContent('Wird geladen ...');
    });

    it('shows loaded pilots without loading them again', () => {
      const pilots = {loading: false, data: [{firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch', lastDate: '2026-07-01'}]};
      const {h} = renderRow(rows['d_adsb_icao_4b1a2c_T_29712345'], {pilots});
      openMenu();
      fireEvent.click(screen.getByRole('button', {name: /Letzte Piloten/}));
      expect(h.onLoadPilots).not.toHaveBeenCalled();
      expect(screen.getByText('Erika Muster · pilot@example.ch · zuletzt 01.07.2026')).toBeInTheDocument();
    });

    it('shows the ICAO address of an unknown registration and offers no pilot hints', () => {
      renderRow(rows['d_adsb_icao_4b0001_L_29712400']);
      expect(screen.getAllByRole('cell')[1]).toHaveTextContent('UnbekanntICAO 4b0001');
      expect(screen.getByText('Ankunft')).toBeInTheDocument();
      openMenu();
      expect(screen.queryByRole('button', {name: /Letzte Piloten/})).toBeNull();
    });

    it('shows the FLARM address of an unknown FLARM device', () => {
      renderRow({...rows['d_adsb_icao_4b0001_L_29712400'], address: 'abcdef', addressType: 'flarm'});
      expect(screen.getByText('FLARM abcdef')).toBeInTheDocument();
    });

    it('renders a row in clarification with note and reviewer', () => {
      renderRow(rows['d_ogn_flarm_abcdef_G_29712500']);
      const row = screen.getByTestId('operator-check-row');
      expect(row).toHaveTextContent('Touch-and-go (Aufsetzen und Durchstarten)');
      expect(row).toHaveTextContent('ADS-B · OGN');
      expect(screen.getByText('Fehlt')).toBeInTheDocument();
      expect(screen.getByText('Pilot per E-Mail angefragt')).toBeInTheDocument();
      expect(screen.getByText('admin@example.ch am 15.07.2026 08:30')).toBeInTheDocument();
      openMenu();
      expect(screen.getByRole('button', {name: /Notiz ergänzen/})).toHaveAttribute('data-cy', 'operator-check-contact');
      expect(screen.getByRole('button', {name: /Erfassen/})).toBeInTheDocument();
    });

    it('renders a count differs row with the edit action', () => {
      const {h} = renderRow(rows['c_arrival_-Narr1']);
      expect(detected()).toHaveTextContent('Ankunft · 3 LandungenADS-B');
      expect(recorded()).toHaveTextContent('11:00 · Ankunft · 1 LandungPiste 30');
      expect(screen.queryByText('Fehlt')).toBeNull();
      expect(screen.queryByRole('button', {name: /Erfassen/})).toBeNull();
      fireEvent.click(screen.getByRole('button', {name: /Bearbeiten/}));
      expect(h.onEdit).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', {name: /Bearbeiten/})).toHaveAttribute('data-cy', 'operator-check-edit');
      openMenu();
      expect(screen.getByRole('button', {name: /Verknüpfen/})).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /Pilot kontaktiert/})).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /Schliessen/})).toBeInTheDocument();
    });

    it('renders a missing tow plane row', () => {
      renderRow(rows.t_HBTOW);
      expect(detected()).toHaveTextContent('Schleppflüge · 5 LandungenOGN');
      expect(recorded().textContent).toBe('Fehlt');
      expect(screen.getByRole('button', {name: /Erfassen/})).toBeInTheDocument();
      openMenu();
      expect(screen.queryByRole('button', {name: /Verknüpfen/})).toBeNull();
      expect(screen.getByRole('button', {name: /Pilot kontaktiert/})).toBeInTheDocument();
    });

    it('renders a not expected row with the reopen action', () => {
      const {h} = renderRow(rows['x_ogn_flarm_dd0002_L_29712800']);
      expect(recorded().textContent).toBe('Segelflug im Schlepp');
      expect(buttonNames()).toHaveLength(1);
      openMenu();
      const reopen = screen.getByRole('button', {name: /Wieder öffnen/});
      expect(reopen).toHaveAttribute('data-cy', 'operator-check-reopen');
      fireEvent.click(reopen);
      expect(h.onReopen).toHaveBeenCalledTimes(1);
    });

    it('renders a closed row, also when the reviewer has no email', () => {
      renderRow(rows['d_adsb_icao_4b0003_T_29712900']);
      expect(screen.getByText('Fehlalarm · Keine Bewegung (z. B. Überflug)')).toBeInTheDocument();
      expect(screen.getByText('Ueberflug')).toBeInTheDocument();
      expect(screen.getByText('am 15.07.2026 09:00')).toBeInTheDocument();
      expect(screen.queryByText(/undefined/)).toBeNull();
      openMenu();
      expect(screen.getByRole('button', {name: /Wieder öffnen/})).toBeInTheDocument();
    });

    it('renders a reopened not expected row as open', () => {
      renderRow({...rows['x_ogn_flarm_dd0002_L_29712800'], status: 'open', resolution: undefined});
      expect(recorded().textContent).toBe('FehltSegelflug im Schlepp');
      expect(screen.queryByRole('button', {name: /Erfassen/})).toBeNull();
      openMenu();
      expect(screen.getByRole('button', {name: /Verknüpfen/})).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /Schliessen/})).toBeInTheDocument();
    });

    it('renders a matched row with both sides and the unlink menu', () => {
      const {h} = renderRow(rows['m_departure_-Ndep2']);
      expect(screen.getAllByRole('cell')[0]).toHaveTextContent('10:08');
      expect(detected()).toHaveTextContent('AbflugPiste 30 · WestADS-B');
      expect(recorded()).toHaveTextContent('10:05 · AbflugPiste 12 · Nordmanuell verknüpft');

      expect(screen.queryByRole('button', {name: /Verknüpfung lösen/})).toBeNull();
      fireEvent.click(screen.getByRole('button', {name: 'Weitere Aktionen'}));
      const unlink = screen.getByRole('button', {name: /Verknüpfung lösen/});
      expect(unlink).toHaveAttribute('data-cy', 'operator-check-unlink');
      fireEvent.click(unlink);
      expect(h.onUnlink).toHaveBeenCalledTimes(1);
    });

    it('marks what differs, times only from 6 minutes on', () => {
      const marked = (text: string) => {
        const color = getComputedStyle(screen.getByText(text)).color;
        return color === 'rgb(160, 106, 0)';
      };
      const row = rows['m_departure_-Ndep2'];
      const {unmount} = renderRow(row);
      ['Piste 30', 'Piste 12', 'West', 'Nord'].forEach(text => expect([text, marked(text)]).toEqual([text, true]));
      unmount();

      const first = renderRow({...row, deviations: {timeDiffMin: -5}});
      expect(recorded()).toHaveTextContent('10:05 · Abflug');
      expect(screen.queryByText('10:05')).toBeNull();
      first.unmount();

      renderRow({...row, deviations: {timeDiffMin: -6}});
      expect(marked('10:05')).toBe(true);
    });

    it('says which part of a touch-and-go is not recorded', () => {
      const row = rows['m_departure_-Ndep2'];
      const {unmount} = renderRow({...row, resolution: 'recorded', deviations: {timeDiffMin: 0, partial: 'takeoff'}});
      expect(screen.getByText('Start nicht erfasst')).toBeInTheDocument();
      expect(screen.queryByText('manuell verknüpft')).toBeNull();
      unmount();
      renderRow({...row, deviations: {timeDiffMin: 0, partial: 'landing'}});
      expect(screen.getByText('Landung nicht erfasst')).toBeInTheDocument();
    });

    it('shows the landings of a tow plane row on both sides', () => {
      const {unmount} = renderRow(rows.t_HBTOW2);
      expect(detected()).toHaveTextContent('Schleppflüge · 10 LandungenOGN');
      expect(recorded().textContent).toBe('9 Landungen');
      unmount();
      // Only departures recorded
      renderRow({...rows.t_HBTOW2, kind: 'count_differs', status: 'open', counts: {recordedLandings: 0, detectedLandings: 10}});
      expect(recorded().textContent).toBe('0 Landungen');
    });

    it('offers no unlink menu on a matched tow plane row, only the edit action', () => {
      const {h} = renderRow(rows.t_HBTOW2);
      expect(screen.queryByRole('button', {name: 'Weitere Aktionen'})).toBeNull();
      expect(buttonNames()).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', {name: /Bearbeiten/}));
      expect(h.onEdit).toHaveBeenCalledTimes(1);
    });

    it('renders a not detected row without actions', () => {
      renderRow(rows['n_arrival_-Narr4']);
      const row = screen.getByTestId('operator-check-row');
      expect(row).toHaveTextContent('Ankunft');
      expect(row).toHaveTextContent('HBNDT');
      expect(row).toHaveTextContent('PA28');
      expect(row).toHaveTextContent('14:30');
      expect(row).toHaveTextContent('Ost');
      expect(screen.getByText('Nicht erkannt')).toBeInTheDocument();
      expect(screen.queryAllByRole('button')).toHaveLength(0);
    });

    it('renders a superseded row with its stored review and without actions', () => {
      renderRow(rows['s_adsb_icao_4b0005_L_29713100']);
      const row = screen.getByTestId('operator-check-row');
      expect(screen.getByText('Nicht mehr erkannt')).toBeInTheDocument();
      expect(screen.getByText('In Abklärung')).toBeInTheDocument();
      expect(screen.getByText('Rueckfrage offen')).toBeInTheDocument();
      expect(screen.getByText('admin@example.ch am 15.07.2026 10:00')).toBeInTheDocument();
      expect(screen.queryAllByRole('button')).toHaveLength(0);
    });

    it('renders rows with absent sources, detection ids and counts', () => {
      const sparse: MatchRow = {
        kind: 'missing',
        status: 'open',
        sortTime: '2026-07-14T07:00:00.000Z',
        localTime: '09:00',
        towPlane: true,
      };
      renderRow(sparse);
      expect(recorded()).toHaveTextContent('Fehlt');
      expect(screen.queryAllByRole('button')).toHaveLength(0);

      renderRow({kind: 'count_differs', status: 'open', sortTime: 'x', localTime: '10:00'});
      expect(screen.getByText('10:00')).toBeInTheDocument();
    });

    it('shows that a link was lost', () => {
      renderRow({...rows['d_adsb_icao_4b1a2c_T_29712345'], linkLost: true});
      expect(screen.getByText('Verknüpfte Bewegung nicht mehr gefunden')).toBeInTheDocument();
      expect(screen.queryByText('Fehlt')).toBeNull();
      expect(screen.getByRole('button', {name: /Erfassen/})).toBeInTheDocument();
    });

    it('shows that a link was lost on a count_differs row as well', () => {
      renderRow({...rows['c_arrival_-Narr1'], linkLost: true});
      expect(screen.getByText('Verknüpfte Bewegung nicht mehr gefunden')).toBeInTheDocument();
      expect(screen.getByText('3 Landungen')).toBeInTheDocument();
      expect(screen.getByText('1 Landung')).toBeInTheDocument();
    });

    it('disables the main action and the menu while an action is pending', () => {
      renderRow(rows['d_adsb_icao_4b1a2c_T_29712345'], {pending: true});
      expect(buttonNames()).toHaveLength(2);
      expect(screen.getByRole('button', {name: /Erfassen/})).toBeDisabled();
      expect(screen.getByRole('button', {name: 'Weitere Aktionen'})).toBeDisabled();
    });

    it('shows a pending action on the menu of a row without a main action', () => {
      renderRow(rows['m_departure_-Ndep2'], {pending: true});
      const toggle = screen.getByRole('button', {name: 'Weitere Aktionen'});
      expect(toggle).toBeDisabled();
      expect(toggle).toHaveTextContent('sync');
    });

    it('falls back to the sector name without a route label', () => {
      delete (global as any).__CONF__;
      renderRow(rows['d_adsb_icao_4b1a2c_T_29712345']);
      expect(screen.getByTestId('operator-check-row')).toHaveTextContent('W');
    });
  });
});
