import {SECTIONS, rowsBySection, sectionOf} from './sections';
import {rows} from '../../modules/movementDetections/testFixtures';

const idsBySection = () => {
  const sections = rowsBySection(rows);
  return Object.fromEntries(SECTIONS.map(name => [name, sections[name].map(entry => entry.id)]));
};

describe('OperatorCheck', () => {
  describe('sections', () => {
    it('puts every row in one section, sorted by time', () => {
      expect(idsBySection()).toEqual({
        todo: [
          'd_adsb_icao_4b1a2c_T_29712345',
          'd_adsb_icao_4b0001_L_29712400',
          'c_arrival_-Narr1',
          't_HBTOW',
        ],
        waiting: ['d_ogn_flarm_abcdef_G_29712500'],
        matching: ['m_departure_-Ndep2', 't_HBTOW2'],
        closed: [
          'x_ogn_flarm_dd0002_L_29712800',
          'd_adsb_icao_4b0003_T_29712900',
          's_adsb_icao_4b0005_L_29713100',
        ],
        notDetected: ['n_arrival_-Narr4'],
      });
      expect(Object.values(idsBySection()).flat()).toHaveLength(Object.keys(rows).length);
    });

    it('shows a reopened exempt row as to check', () => {
      expect(sectionOf({...rows['x_ogn_flarm_dd0002_L_29712800'], status: 'open'})).toBe('todo');
    });

    it('sorts rows of the same time by id', () => {
      const row = rows['d_adsb_icao_4b1a2c_T_29712345'];
      const ids = rowsBySection({
        b: {...row, sortTime: '2026-07-14T08:00:00.000Z'},
        a: {...row, sortTime: '2026-07-14T08:00:00.000Z'},
        c: {...row, sortTime: '2026-07-14T07:00:00.000Z'},
      }).todo.map(entry => entry.id);
      expect(ids).toEqual(['c', 'a', 'b']);
    });

    it('handles absent rows', () => {
      expect(rowsBySection(undefined).todo).toEqual([]);
      expect(rowsBySection(null).matching).toEqual([]);
    });
  });
});
