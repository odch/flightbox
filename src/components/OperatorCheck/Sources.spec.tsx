import React from 'react';
import '../../i18n';
import {renderWithTheme, screen} from '../../../test/renderWithTheme';
import {SourceWarnings, SourceWindows, coverageWindow, hasSourceData} from './Sources';

const adsb = {count: 47, coverage: {startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z'}};
const ogn = {count: 5, coverage: {startAt: '2026-07-14T05:41:00.000Z', endAt: '2026-07-14T19:31:05.000Z'}};

const warnings = () => screen.queryAllByTestId('operator-check-source-warning').map(node => node.textContent);

describe('OperatorCheck', () => {
  describe('Sources', () => {
    it('warns about missing and deleted data only', () => {
      const {unmount} = renderWithTheme(<SourceWarnings sources={{adsb, ogn}}/>);
      expect(warnings()).toEqual([]);
      unmount();

      const second = renderWithTheme(<SourceWarnings sources={{ogn: {...ogn, purgedAt: 1}}}/>);
      expect(warnings()).toEqual([
        'Keine ADS-B-Daten für diesen Tag: Der Abgleich ist unvollständig.',
        'Die OGN-Daten dieses Tages wurden gelöscht: Der Abgleich ist unvollständig.',
      ]);
      second.unmount();

      renderWithTheme(<SourceWarnings sources={undefined}/>);
      expect(warnings()).toHaveLength(2);
    });

    it('shows the period of the sources with data', () => {
      const {unmount} = renderWithTheme(<SourceWindows sources={{adsb, ogn}}/>);
      expect(screen.getByTestId('operator-check-sources'))
        .toHaveTextContent('Ausgewerteter Zeitraum: ADS-B 00:00–24:00 · OGN 07:41–21:31');
      unmount();

      renderWithTheme(<SourceWindows sources={{adsb: {...adsb, purgedAt: 1}}}/>);
      expect(screen.queryByTestId('operator-check-sources')).toBeNull();
    });

    it('knows whether any source has data', () => {
      expect(hasSourceData({ogn})).toBe(true);
      expect(hasSourceData({ogn: {...ogn, purgedAt: 1}})).toBe(false);
      expect(hasSourceData(undefined)).toBe(false);
    });

    it('computes the local window, with 24:00 for the end of the day', () => {
      expect(coverageWindow({coverage: {startAt: '2026-01-14T00:00:00.000Z', endAt: '2026-01-14T22:59:59.999Z'}}))
        .toEqual({from: '01:00', to: '24:00'});
      expect(coverageWindow({coverage: {startAt: '2026-07-14T00:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z'}}))
        .toEqual({from: '02:00', to: '24:00'});
      expect(coverageWindow({coverage: {startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T19:31:05.000Z'}}))
        .toEqual({from: '00:00', to: '21:31'});
      expect(coverageWindow({})).toBeNull();
      expect(coverageWindow({coverage: {startAt: 'x', endAt: 'y'}})).toBeNull();
    });
  });
});
