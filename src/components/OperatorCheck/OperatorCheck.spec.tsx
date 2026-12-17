import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent, within} from '../../../test/renderWithTheme';
import OperatorCheck, {OperatorCheckProps} from './OperatorCheck';
import {DATE, dayData, rows} from '../../modules/movementDetections/testFixtures';

jest.mock('scroll-into-view', () => jest.fn());

const makeProps = (overrides: Partial<OperatorCheckProps> = {}): OperatorCheckProps => ({
  date: DATE,
  filter: 'open',
  day: {loading: false, data: dayData},
  pendingActions: {},
  actionError: null,
  pilots: {},
  linkCandidates: {date: null, loading: false, data: []},
  setDate: jest.fn(),
  setFilter: jest.fn(),
  performAction: jest.fn(),
  loadPilots: jest.fn(),
  loadLinkCandidates: jest.fn(),
  recordFromRow: jest.fn(),
  editFromRow: jest.fn(),
  watchDayStart: jest.fn(),
  watchDayStop: jest.fn(),
  ...overrides,
});

const rowCount = () => screen.queryAllByTestId('operator-check-row').length;

describe('OperatorCheck', () => {
  describe('OperatorCheck', () => {
    beforeEach(() => {
      (global as any).__CONF__ = {aerodrome: {departureRoutes: {}, arrivalRoutes: {}}};
    });

    afterEach(() => {
      delete (global as any).__CONF__;
    });

    it('shows title, description and attribution', () => {
      renderWithTheme(<OperatorCheck {...makeProps()}/>);
      expect(screen.getByText('Abgleich mit Tracking-Daten')).toBeInTheDocument();
      expect(screen.getByText(/Vergleicht die in Flightbox erfassten Bewegungen/)).toBeInTheDocument();
      expect(screen.getByText('Enthält Daten von adsb.lol (ODbL) und dem Open Glider Network (ODbL).')).toBeInTheDocument();
    });

    it('shows loading while the day is loading', () => {
      renderWithTheme(<OperatorCheck {...makeProps({day: {loading: true, data: null}})}/>);
      expect(screen.getByText('Bitte warten ...')).toBeInTheDocument();
      expect(screen.queryByText('Für diesen Tag liegen keine Tracking-Daten vor.')).toBeNull();
    });

    it('says when there is no data for the day', () => {
      renderWithTheme(<OperatorCheck {...makeProps({day: {loading: false, data: null}})}/>);
      expect(screen.getByText('Für diesen Tag liegen keine Tracking-Daten vor.')).toBeInTheDocument();
      expect(screen.getByText(/Enthält Daten von adsb.lol/)).toBeInTheDocument();
    });

    it('shows the summary in German', () => {
      renderWithTheme(<OperatorCheck {...makeProps()}/>);
      expect(screen.getByTestId('operator-check-summary')).toHaveTextContent(
        '9 erkannt · 3 übereinstimmend · 4 fehlend · Abdeckung 3 von 4 Flightbox-Bewegungen'
      );
    });

    it('shows the sources line', () => {
      renderWithTheme(<OperatorCheck {...makeProps()}/>);
      const items = within(screen.getByTestId('operator-check-sources')).getAllByRole('listitem')
        .map(item => item.textContent);
      expect(items).toEqual(['ADS-B: 47 erkannt · 02:00–24:00', 'OGN: keine Daten']);
    });

    it('shows purged sources and partial OGN windows', () => {
      const data = {
        ...dayData,
        sources: {
          adsb: {count: 3, purgedAt: 1},
          ogn: {
            count: 5,
            coverage: {startAt: '2026-07-13T21:31:05.000Z', endAt: '2026-07-14T19:31:05.000Z', complete: true},
          },
        },
      };
      renderWithTheme(<OperatorCheck {...makeProps({day: {loading: false, data}})}/>);
      const items = within(screen.getByTestId('operator-check-sources')).getAllByRole('listitem')
        .map(item => item.textContent);
      expect(items).toEqual(['ADS-B: Daten gelöscht', 'OGN: 5 erkannt · 23:31–21:31']);
    });

    it('lists the rows of the filter, sorted by time', () => {
      renderWithTheme(<OperatorCheck {...makeProps()}/>);
      expect(screen.getAllByTestId('operator-check-row').map(row => row.getAttribute('data-kind')))
        .toEqual(['missing', 'missing', 'count_differs', 'missing']);
    });

    it('shows the filter counts and changes the filter', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      expect(screen.getByText('Offen (4)')).toBeInTheDocument();
      expect(screen.getByText('In Abklärung (1)')).toBeInTheDocument();
      expect(screen.getByText('Erledigt (2)')).toBeInTheDocument();
      expect(screen.getByText('Übereinstimmend (2)')).toBeInTheDocument();
      fireEvent.click(screen.getByText('Alle'));
      expect(props.setFilter).toHaveBeenCalledWith('all');
    });

    it('shows not detected and superseded rows in "Alle" only', () => {
      renderWithTheme(<OperatorCheck {...makeProps({filter: 'all'})}/>);
      expect(rowCount()).toBe(11);
      expect(screen.getByText('Nicht erkannt')).toBeInTheDocument();
      expect(screen.getByText('Nicht mehr erkannt (bereits bearbeitet)')).toBeInTheDocument();
    });

    it('says when no row matches the filter', () => {
      const data = {...dayData, match: {...dayData.match, rows: {'m_departure_-Ndep2': rows['m_departure_-Ndep2']}}};
      renderWithTheme(<OperatorCheck {...makeProps({day: {loading: false, data}})}/>);
      expect(screen.getByText('Keine Einträge für diesen Filter.')).toBeInTheDocument();
    });

    it('renders a day without match and rows', () => {
      renderWithTheme(<OperatorCheck {...makeProps({day: {loading: false, data: {sources: dayData.sources}}})}/>);
      expect(screen.getByText('Keine Einträge für diesen Filter.')).toBeInTheDocument();
      expect(screen.queryByTestId('operator-check-summary')).toBeNull();
    });

    it('shows an action error', () => {
      renderWithTheme(<OperatorCheck {...makeProps({actionError: {key: 'a', code: 'conflict'}})}/>);
      expect(screen.getByRole('alert')).toHaveTextContent('Die Daten haben sich geändert. Bitte erneut versuchen.');
    });

    it('says that a recorded movement was saved but not linked', () => {
      renderWithTheme(<OperatorCheck {...makeProps({actionError: {key: 'a', code: 'invalid_request', origin: 'linkAfterSave'}})}/>);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Die Bewegung wurde gespeichert, konnte aber nicht verknüpft werden. Bitte manuell verknüpfen.'
      );
    });

    it('navigates between days', () => {
      const props = makeProps({date: '2026-07-14'});
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getByRole('button', {name: /Vorheriger Tag/}));
      expect(props.setDate).toHaveBeenCalledWith('2026-07-13');
      fireEvent.click(screen.getByRole('button', {name: /Nächster Tag/}));
      expect(props.setDate).toHaveBeenCalledWith('2026-07-15');
    });

    it('records from a row', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getAllByRole('button', {name: /Erfassen/})[0]);
      expect(props.recordFromRow).toHaveBeenCalledWith('d_adsb_icao_4b1a2c_T_29712345');
    });

    it('edits the movement of a count differs row', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getByRole('button', {name: /Bewegung bearbeiten/}));
      expect(props.editFromRow).toHaveBeenCalledWith('c_arrival_-Narr1');
    });

    it('contacts the pilot through the dialog', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getAllByRole('button', {name: /Pilot kontaktiert/})[0]);
      fireEvent.change(screen.getByLabelText('Notiz'), {target: {value: 'Angerufen'}});
      fireEvent.click(screen.getByRole('button', {name: /Speichern/}));

      expect(props.performAction).toHaveBeenCalledWith({
        action: 'contact',
        note: 'Angerufen',
        detectionIds: ['adsb_icao_4b1a2c_T_29712345'],
      });
      expect(screen.queryByLabelText('Notiz')).toBeNull();
    });

    it('closes a row through the dialog', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getAllByRole('button', {name: /expand_more Schliessen/})[1]);
      fireEvent.click(screen.getByText('Fehlalarm'));
      fireEvent.click(screen.getByText('Falsches Flugzeug'));
      fireEvent.click(screen.getByRole('button', {name: /^done Schliessen$/}));

      expect(props.performAction).toHaveBeenCalledWith({
        action: 'close',
        resolution: 'false_alarm',
        reason: 'wrong_aircraft',
        detectionIds: ['adsb_icao_4b0001_L_29712400'],
      });
    });

    it('opens the link dialog, which loads the candidates', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getAllByRole('button', {name: /link Verknüpfen/})[0]);
      expect(props.loadLinkCandidates).toHaveBeenCalledWith(DATE);
      expect(screen.getByText('Mit Bewegung verknüpfen')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', {name: 'Abbrechen'}));
      expect(screen.queryByText('Mit Bewegung verknüpfen')).toBeNull();
    });

    it('reopens a closed row', () => {
      const props = makeProps({filter: 'done'});
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getAllByRole('button', {name: /Wieder öffnen/})[0]);
      expect(props.performAction).toHaveBeenCalledWith({
        action: 'reopen',
        detectionIds: ['ogn_flarm_dd0002_L_29712800'],
      });
    });

    it('unlinks a matched row after confirmation', () => {
      const props = makeProps({filter: 'matching'});
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getByRole('button', {name: 'Weitere Aktionen'}));
      fireEvent.click(screen.getByRole('button', {name: /Verknüpfung lösen/}));

      expect(screen.getByText('Soll die Verknüpfung mit der Flightbox-Bewegung gelöst werden?')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', {name: /link_off Lösen/}));

      expect(props.performAction).toHaveBeenCalledWith({
        action: 'unlink',
        movement: {type: 'departure', key: '-Ndep2'},
        detectionIds: ['adsb_icao_4b0004_T_29712480'],
      });
    });

    it('does not unlink when the confirmation is cancelled', () => {
      const props = makeProps({filter: 'matching'});
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getByRole('button', {name: 'Weitere Aktionen'}));
      fireEvent.click(screen.getByRole('button', {name: /Verknüpfung lösen/}));
      fireEvent.click(screen.getByRole('button', {name: 'Abbrechen'}));
      expect(props.performAction).not.toHaveBeenCalled();
    });

    it('loads the pilots of a registration', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getAllByRole('button', {name: /Letzte Piloten/})[0]);
      expect(props.loadPilots).toHaveBeenCalledWith('HBXYZ');
    });

    it('disables the buttons of a pending row', () => {
      const props = makeProps({pendingActions: {'adsb_icao_4b1a2c_T_29712345': true}});
      renderWithTheme(<OperatorCheck {...props}/>);
      const [first, second] = screen.getAllByTestId('operator-check-row');
      expect(within(first).getByRole('button', {name: /Erfassen/})).toBeDisabled();
      expect(within(second).getByRole('button', {name: /Erfassen/})).not.toBeDisabled();
    });
  });
});
