import {filterCounts, filterRows, matchesFilter, sortedRows} from './filterRows';
import {rows} from '../../modules/movementDetections/testFixtures';

describe('OperatorCheck', () => {
  describe('filterRows', () => {
    it('matches the filter predicates', () => {
      expect(matchesFilter(rows['d_adsb_icao_4b1a2c_T_29712345'], 'open')).toBe(true);
      expect(matchesFilter(rows['d_ogn_flarm_abcdef_G_29712500'], 'in_clarification')).toBe(true);
      expect(matchesFilter(rows['d_ogn_flarm_abcdef_G_29712500'], 'open')).toBe(false);
      expect(matchesFilter(rows['x_ogn_flarm_dd0002_L_29712800'], 'done')).toBe(true);
      expect(matchesFilter(rows['m_departure_-Ndep2'], 'matching')).toBe(true);
      expect(matchesFilter(rows['m_departure_-Ndep2'], 'open')).toBe(false);
      expect(matchesFilter(rows['n_arrival_-Narr4'], 'all')).toBe(true);
      expect(matchesFilter(rows['n_arrival_-Narr4'], 'open')).toBe(false);
      expect(matchesFilter(rows['s_adsb_icao_4b0005_L_29713100'], 'in_clarification')).toBe(false);
    });

    it('sorts by time, then by row id', () => {
      const ids = sortedRows({
        b: {...rows['d_adsb_icao_4b1a2c_T_29712345'], sortTime: '2026-07-14T08:00:00.000Z'},
        a: {...rows['d_adsb_icao_4b1a2c_T_29712345'], sortTime: '2026-07-14T08:00:00.000Z'},
        c: {...rows['d_adsb_icao_4b1a2c_T_29712345'], sortTime: '2026-07-14T07:00:00.000Z'},
      }).map(entry => entry.id);
      expect(ids).toEqual(['c', 'a', 'b']);
    });

    it('filters the sorted rows', () => {
      expect(filterRows(rows, 'open').map(entry => entry.id)).toEqual([
        'd_adsb_icao_4b1a2c_T_29712345',
        'd_adsb_icao_4b0001_L_29712400',
        'c_arrival_-Narr1',
        't_HBTOW',
      ]);
      expect(filterRows(rows, 'matching').map(entry => entry.id)).toEqual(['m_departure_-Ndep2', 't_HBTOW2']);
      expect(filterRows(rows, 'all')).toHaveLength(Object.keys(rows).length);
    });

    it('counts the rows per filter', () => {
      expect(filterCounts(rows)).toEqual({
        open: 4,
        in_clarification: 1,
        done: 2,
        matching: 2,
        all: 11,
      });
    });

    it('handles absent rows', () => {
      expect(filterRows(undefined, 'all')).toEqual([]);
      expect(filterCounts(null)).toEqual({open: 0, in_clarification: 0, done: 0, matching: 0, all: 0});
    });
  });
});
