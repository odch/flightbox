import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent, within} from '../../../test/renderWithTheme';
import OperatorCheck, {OperatorCheckProps} from './OperatorCheck';
import {DATE, dayData, rows} from '../../modules/movementDetections/testFixtures';
import {DayData} from '../../modules/movementDetections/types';

jest.mock('scroll-into-view', () => jest.fn());

const makeProps = (overrides: Partial<OperatorCheckProps> = {}): OperatorCheckProps => ({
  date: DATE,
  day: {loading: false, data: dayData},
  pendingActions: {},
  actionError: null,
  pilots: {},
  linkCandidates: {date: null, loading: false, data: []},
  setDate: jest.fn(),
  performAction: jest.fn(),
  loadPilots: jest.fn(),
  loadLinkCandidates: jest.fn(),
  recordFromRow: jest.fn(),
  editFromRow: jest.fn(),
  watchDayStart: jest.fn(),
  watchDayStop: jest.fn(),
  ...overrides,
});

const toggleSection = (name: RegExp) => fireEvent.click(screen.getByRole('button', {name}));

const sectionTexts = () => screen.getAllByRole('heading', {level: 3})
  .map(heading => heading.textContent);

const withRows = (names: string[], sources = dayData.sources): DayData => ({
  sources,
  match: {rows: Object.fromEntries(names.map(name => [name, rows[name]]))},
});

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
      expect(screen.getByText(/Vergleicht die per ADS-B und FLARM\/OGN erkannten Starts und Landungen/)).toBeInTheDocument();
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

    it('shows the rows in sections, whose counts add up', () => {
      renderWithTheme(<OperatorCheck {...makeProps()}/>);
      const texts = sectionTexts();
      expect(texts).toHaveLength(5);
      expect(texts[0]).toMatch(/^4Zu prüfen/);
      expect(texts[1]).toMatch(/^1In Abklärung/);
      expect(texts[2]).toMatch(/^2Stimmt überein/);
      expect(texts[3]).toMatch(/^3Kein Eintrag nötig/);
      expect(texts[4]).toMatch(/^1Nur in Flightbox/);
      expect(texts.reduce((sum, text) => sum + parseInt(text!, 10), 0)).toBe(Object.keys(rows).length);
    });

    it('opens only the sections that need work, their rows sorted by time', () => {
      renderWithTheme(<OperatorCheck {...makeProps()}/>);
      const kindsIn = (name: string) => within(screen.getByTestId(`operator-check-section-${name}`))
        .queryAllByTestId('operator-check-row').map(row => row.getAttribute('data-kind'));
      expect(kindsIn('todo')).toEqual(['missing', 'missing', 'count_differs', 'missing']);
      expect(kindsIn('waiting')).toEqual(['missing']);
      ['matching', 'closed', 'notDetected'].forEach(name => expect(kindsIn(name)).toEqual([]));

      const toggle = screen.getByRole('button', {name: /Nur in Flightbox/});
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(kindsIn('notDetected')).toEqual(['not_detected']);
      fireEvent.click(toggle);
      expect(kindsIn('notDetected')).toEqual([]);
    });

    it('says when there is nothing to check and leaves out empty sections', () => {
      const data = withRows(['m_departure_-Ndep2']);
      renderWithTheme(<OperatorCheck {...makeProps({day: {loading: false, data}})}/>);
      expect(screen.getByText('Nichts zu prüfen')).toBeInTheDocument();
      expect(sectionTexts()).toHaveLength(1);
    });

    it('does not say so without any tracking data', () => {
      const data = withRows(['n_arrival_-Narr4'], {adsb: {purgedAt: 1}});
      renderWithTheme(<OperatorCheck {...makeProps({day: {loading: false, data}})}/>);
      expect(screen.queryByText('Nichts zu prüfen')).toBeNull();
      expect(screen.getAllByTestId('operator-check-source-warning')).toHaveLength(2);
    });

    it('renders a day without match and rows', () => {
      renderWithTheme(<OperatorCheck {...makeProps({day: {loading: false, data: {sources: dayData.sources}}})}/>);
      expect(screen.getByText('Keine Starts oder Landungen an diesem Tag.')).toBeInTheDocument();
      expect(screen.queryByText('Nichts zu prüfen')).toBeNull();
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
      fireEvent.click(screen.getByRole('button', {name: /Bearbeiten/}));
      expect(props.editFromRow).toHaveBeenCalledWith('c_arrival_-Narr1');
    });

    it('contacts the pilot through the dialog', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getAllByRole('button', {name: 'Weitere Aktionen'})[0]);
      fireEvent.click(screen.getByRole('button', {name: /phone Pilot kontaktiert/}));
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
      fireEvent.click(screen.getAllByRole('button', {name: 'Weitere Aktionen'})[1]);
      fireEvent.click(screen.getByRole('button', {name: /done Schliessen/}));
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
      fireEvent.click(screen.getAllByRole('button', {name: 'Weitere Aktionen'})[0]);
      fireEvent.click(screen.getByRole('button', {name: /link Verknüpfen/}));
      expect(props.loadLinkCandidates).toHaveBeenCalledWith(DATE);
      expect(screen.getByText('Mit Bewegung verknüpfen')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', {name: 'Abbrechen'}));
      expect(screen.queryByText('Mit Bewegung verknüpfen')).toBeNull();
    });

    it('reopens a closed row', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      toggleSection(/Kein Eintrag nötig/);
      fireEvent.click(within(screen.getByTestId('operator-check-section-closed')).getAllByRole('button', {name: 'Weitere Aktionen'})[0]);
      fireEvent.click(screen.getByRole('button', {name: /Wieder öffnen/}));
      expect(props.performAction).toHaveBeenCalledWith({
        action: 'reopen',
        detectionIds: ['ogn_flarm_dd0002_L_29712800'],
      });
    });

    it('unlinks a matched row after confirmation', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      toggleSection(/Stimmt überein/);
      fireEvent.click(within(screen.getByTestId('operator-check-section-matching')).getByRole('button', {name: 'Weitere Aktionen'}));
      fireEvent.click(screen.getByRole('button', {name: /Verknüpfung lösen/}));

      expect(screen.getByText('Soll die Verknüpfung mit der Flightbox-Bewegung gelöst werden?')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', {name: /close Lösen/}));

      expect(props.performAction).toHaveBeenCalledWith({
        action: 'unlink',
        movement: {type: 'departure', key: '-Ndep2'},
        detectionIds: ['adsb_icao_4b0004_T_29712480'],
      });
    });

    it('does not unlink when the confirmation is cancelled', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      toggleSection(/Stimmt überein/);
      fireEvent.click(within(screen.getByTestId('operator-check-section-matching')).getByRole('button', {name: 'Weitere Aktionen'}));
      fireEvent.click(screen.getByRole('button', {name: /Verknüpfung lösen/}));
      fireEvent.click(screen.getByRole('button', {name: 'Abbrechen'}));
      expect(props.performAction).not.toHaveBeenCalled();
    });

    it('loads the pilots of a registration', () => {
      const props = makeProps();
      renderWithTheme(<OperatorCheck {...props}/>);
      fireEvent.click(screen.getAllByRole('button', {name: 'Weitere Aktionen'})[0]);
      fireEvent.click(screen.getByRole('button', {name: /Letzte Piloten/}));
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
