import React from 'react';
import '../../i18n';
import {renderWithTheme, screen} from '../../../test/renderWithTheme';
import SummaryLine from './SummaryLine';
import SourcesLine, {coverageWindow} from './SourcesLine';

describe('OperatorCheck', () => {
  describe('SummaryLine', () => {
    it('shows the summary', () => {
      renderWithTheme(<SummaryLine summary={{
        detected: 12, matched: 9, missing: 2, notExpected: 0, notDetected: 1, superseded: 0,
        open: 2, inClarification: 0, done: 0, coverage: {recorded: 11, withDetection: 9},
      }}/>);
      expect(screen.getByTestId('operator-check-summary')).toHaveTextContent(
        '12 erkannt · 9 übereinstimmend · 2 fehlend · Abdeckung 9 von 11 Flightbox-Bewegungen'
      );
    });

    it('shows zeros for absent values', () => {
      renderWithTheme(<SummaryLine summary={{} as any}/>);
      expect(screen.getByTestId('operator-check-summary')).toHaveTextContent(
        '0 erkannt · 0 übereinstimmend · 0 fehlend · Abdeckung 0 von 0 Flightbox-Bewegungen'
      );
    });
  });

  describe('SourcesLine', () => {
    it('shows both sources as missing without sources', () => {
      renderWithTheme(<SourcesLine sources={undefined}/>);
      expect(screen.getAllByRole('listitem').map(item => item.textContent))
        .toEqual(['ADS-B: keine Daten', 'OGN: keine Daten']);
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
