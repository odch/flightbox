import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent, within} from '../../../test/renderWithTheme';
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
      expect(screen.getByText('Nicht in Flightbox')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', {name: /Erfassen/}));
      expect(h.onRecord).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', {name: /Verknüpfen/}));
      expect(h.onLink).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', {name: /Pilot kontaktiert/}));
      expect(h.onContact).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', {name: /Schliessen/}));
      expect(h.onClose).toHaveBeenCalledTimes(1);

      expect(screen.getByRole('button', {name: /Erfassen/})).toHaveAttribute('data-cy', 'operator-check-record');
      expect(screen.getByRole('button', {name: /Verknüpfen/})).toHaveAttribute('data-cy', 'operator-check-link');
      expect(screen.getByRole('button', {name: /Pilot kontaktiert/})).toHaveAttribute('data-cy', 'operator-check-contact');
      expect(screen.getByRole('button', {name: /Schliessen/})).toHaveAttribute('data-cy', 'operator-check-close');
    });

    it('loads the recent pilots when the hint is opened', () => {
      const {h} = renderRow(rows['d_adsb_icao_4b1a2c_T_29712345']);
      fireEvent.click(screen.getByRole('button', {name: /Letzte Piloten/}));
      expect(h.onLoadPilots).toHaveBeenCalledWith('HBXYZ');
      expect(screen.getByText('Wird geladen ...')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', {name: /Letzte Piloten/}));
      expect(screen.queryByText('Wird geladen ...')).toBeNull();
    });

    it('exposes the expanded state of the pilot hints', () => {
      renderRow(rows['d_adsb_icao_4b1a2c_T_29712345']);
      const toggle = screen.getByRole('button', {name: /Letzte Piloten/});
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      const controls = toggle.getAttribute('aria-controls');
      expect(controls).toBeTruthy();
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(document.getElementById(controls!)).toHaveTextContent('Wird geladen ...');
    });

    it('shows loaded pilots without loading them again', () => {
      const pilots = {loading: false, data: [{firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch', lastDate: '2026-07-01'}]};
      const {h} = renderRow(rows['d_adsb_icao_4b1a2c_T_29712345'], {pilots});
      fireEvent.click(screen.getByRole('button', {name: /Letzte Piloten/}));
      expect(h.onLoadPilots).not.toHaveBeenCalled();
      expect(screen.getByText('Erika Muster · pilot@example.ch · zuletzt 01.07.2026')).toBeInTheDocument();
    });

    it('shows the ICAO address of an unknown registration and offers no pilot hints', () => {
      renderRow(rows['d_adsb_icao_4b0001_L_29712400']);
      expect(screen.getByText('ICAO 4b0001')).toBeInTheDocument();
      expect(screen.getByText('Ankunft')).toBeInTheDocument();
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
      expect(screen.getByText('In Abklärung')).toBeInTheDocument();
      expect(screen.getByText('Pilot per E-Mail angefragt')).toBeInTheDocument();
      expect(screen.getByText('admin@example.ch am 15.07.2026 08:30')).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /Notiz ergänzen/})).toHaveAttribute('data-cy', 'operator-check-contact');
      expect(screen.getByRole('button', {name: /Erfassen/})).toBeInTheDocument();
    });

    it('renders a count differs row with the edit action', () => {
      const {h} = renderRow(rows['c_arrival_-Narr1']);
      expect(screen.getByText('Flightbox: 1 Landungen · erkannt: 3')).toBeInTheDocument();
      expect(screen.queryByRole('button', {name: /Erfassen/})).toBeNull();
      fireEvent.click(screen.getByRole('button', {name: /Bewegung bearbeiten/}));
      expect(h.onEdit).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', {name: /Bewegung bearbeiten/})).toHaveAttribute('data-cy', 'operator-check-edit');
      expect(screen.getByRole('button', {name: /Verknüpfen/})).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /Pilot kontaktiert/})).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /Schliessen/})).toBeInTheDocument();
    });

    it('renders a missing tow plane row', () => {
      renderRow(rows.t_HBTOW);
      expect(screen.getByText('Schleppflüge')).toBeInTheDocument();
      expect(screen.getByText('Schleppflugzeug: 5 Landungen erkannt, keine in Flightbox')).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /Erfassen/})).toBeInTheDocument();
      expect(screen.queryByRole('button', {name: /Verknüpfen/})).toBeNull();
      expect(screen.getByRole('button', {name: /Pilot kontaktiert/})).toBeInTheDocument();
    });

    it('renders a not expected row with the reopen action', () => {
      const {h} = renderRow(rows['x_ogn_flarm_dd0002_L_29712800']);
      expect(screen.getByText('Nicht erwartet: Segelflug im Schlepp')).toBeInTheDocument();
      expect(buttonNames()).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', {name: /Wieder öffnen/}));
      expect(h.onReopen).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', {name: /Wieder öffnen/})).toHaveAttribute('data-cy', 'operator-check-reopen');
    });

    it('renders a closed row, also when the reviewer has no email', () => {
      renderRow(rows['d_adsb_icao_4b0003_T_29712900']);
      expect(screen.getByText('Fehlalarm · Keine Bewegung (z. B. Überflug)')).toBeInTheDocument();
      expect(screen.getByText('Ueberflug')).toBeInTheDocument();
      expect(screen.getByText('am 15.07.2026 09:00')).toBeInTheDocument();
      expect(screen.queryByText(/undefined/)).toBeNull();
      expect(screen.getByRole('button', {name: /Wieder öffnen/})).toBeInTheDocument();
    });

    it('renders a reopened not expected row as open', () => {
      renderRow({...rows['x_ogn_flarm_dd0002_L_29712800'], status: 'open', resolution: undefined});
      expect(screen.getByText('Nicht erwartet: Segelflug im Schlepp')).toBeInTheDocument();
      expect(screen.queryByRole('button', {name: /Erfassen/})).toBeNull();
      expect(screen.getByRole('button', {name: /Verknüpfen/})).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /Schliessen/})).toBeInTheDocument();
    });

    it('renders a matched row with deviations, badge and the unlink menu', () => {
      const {h} = renderRow(rows['m_departure_-Ndep2']);
      expect(screen.getByText(/Erfasst: 10:05 · Abflug/)).toBeInTheDocument();
      expect(screen.getByText('manuell verknüpft')).toBeInTheDocument();
      expect(screen.getByText('Flightbox: Piste 12 · erkannt: 30')).toBeInTheDocument();
      expect(screen.getByText('Flightbox: Route Nord · erkannt: West')).toBeInTheDocument();
      expect(screen.getByText('Zeitdifferenz: +3 min')).toBeInTheDocument();

      expect(screen.queryByRole('button', {name: /Verknüpfung lösen/})).toBeNull();
      fireEvent.click(screen.getByRole('button', {name: 'Weitere Aktionen'}));
      const unlink = screen.getByRole('button', {name: /Verknüpfung lösen/});
      expect(unlink).toHaveAttribute('data-cy', 'operator-check-unlink');
      fireEvent.click(unlink);
      expect(h.onUnlink).toHaveBeenCalledTimes(1);
    });

    it('shows negative time differences, partial matches and the recorded badge', () => {
      renderRow({
        ...rows['m_departure_-Ndep2'],
        resolution: 'recorded',
        deviations: {timeDiffMin: -4, partial: 'takeoff'},
      });
      expect(screen.getByText('erfasst')).toBeInTheDocument();
      expect(screen.getByText('Zeitdifferenz: -4 min')).toBeInTheDocument();
      expect(screen.getByText('Start nicht erfasst')).toBeInTheDocument();
    });

    it('offers no unlink menu on a matched tow plane row, only the edit action', () => {
      const {h} = renderRow(rows.t_HBTOW2);
      expect(screen.queryByRole('button', {name: 'Weitere Aktionen'})).toBeNull();
      expect(buttonNames()).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', {name: /Bewegung bearbeiten/}));
      expect(h.onEdit).toHaveBeenCalledTimes(1);
    });

    it('renders a not detected row greyed and without actions', () => {
      renderRow(rows['n_arrival_-Narr4']);
      const row = screen.getByTestId('operator-check-row');
      expect(row).toHaveAttribute('data-greyed', 'true');
      expect(row).toHaveTextContent('Ankunft');
      expect(row).toHaveTextContent('HBNDT');
      expect(row).toHaveTextContent('PA28');
      expect(row).toHaveTextContent('14:30');
      expect(row).toHaveTextContent('Ost');
      expect(screen.getByText('Nicht erkannt')).toBeInTheDocument();
      expect(screen.queryAllByRole('button')).toHaveLength(0);
    });

    it('renders a superseded row greyed with its stored review and without actions', () => {
      renderRow(rows['s_adsb_icao_4b0005_L_29713100']);
      const row = screen.getByTestId('operator-check-row');
      expect(row).toHaveAttribute('data-greyed', 'true');
      expect(screen.getByText('Nicht mehr erkannt (bereits bearbeitet)')).toBeInTheDocument();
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
      expect(screen.getByText('Schleppflugzeug: 0 Landungen erkannt, keine in Flightbox')).toBeInTheDocument();
      expect(screen.queryAllByRole('button')).toHaveLength(0);

      renderRow({kind: 'count_differs', status: 'open', sortTime: 'x', localTime: '10:00'});
      expect(screen.getByText('Flightbox: 0 Landungen · erkannt: 0')).toBeInTheDocument();
    });

    it('shows that a link was lost', () => {
      renderRow({...rows['d_adsb_icao_4b1a2c_T_29712345'], linkLost: true});
      expect(screen.getByText('Verknüpfte Bewegung nicht mehr gefunden')).toBeInTheDocument();
      expect(screen.queryByText('Nicht in Flightbox')).toBeNull();
      expect(screen.getByRole('button', {name: /Erfassen/})).toBeInTheDocument();
    });

    it('shows that a link was lost on a count_differs row as well', () => {
      renderRow({...rows['c_arrival_-Narr1'], linkLost: true});
      expect(screen.getByText('Verknüpfte Bewegung nicht mehr gefunden')).toBeInTheDocument();
      expect(screen.getByText(/^Flightbox: \d+ Landungen · erkannt: \d+$/)).toBeInTheDocument();
    });

    it('disables the buttons while an action is pending', () => {
      renderRow(rows['d_adsb_icao_4b1a2c_T_29712345'], {pending: true});
      const row = screen.getByTestId('operator-check-row');
      ['operator-check-record', 'operator-check-link', 'operator-check-contact', 'operator-check-close']
        .forEach(cy => expect(within(row).getByRole('button', {name: new RegExp(
          {
            'operator-check-record': 'Erfassen',
            'operator-check-link': 'Verknüpfen',
            'operator-check-contact': 'Pilot kontaktiert',
            'operator-check-close': 'Schliessen',
          }[cy] as string
        )})).toBeDisabled());
    });

    it('falls back to the sector name without a route label', () => {
      delete (global as any).__CONF__;
      renderRow(rows['d_adsb_icao_4b1a2c_T_29712345']);
      expect(screen.getByTestId('operator-check-row')).toHaveTextContent('W');
    });
  });
});
