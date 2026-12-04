import de from '../../locales/de.json';
import en from '../../locales/en.json';
import { LABELLED_RUNWAY_TYPES, asksForRunway, getPprRunwayChoices, runwayItems, runwayLabel } from './runways';

// Arrays in __CONF__ arrive as index-keyed objects (packinize in
// projects/index.js). Langenthal: the asphalt runway 05/23 and the grass
// runway 05R/23L.
const LSPL_RUNWAYS = {
  0: { name: '05', type: 'A' },
  1: { name: '23', type: 'A' },
  2: { name: '05R', type: 'G' },
  3: { name: '23L', type: 'G' },
};

const LABELS: Record<string, string> = { 'ppr.runwayTypes.A': 'Hartbelag', 'ppr.runwayTypes.G': 'Gras' };
const t = (key: string) => LABELS[key] || key;

const setAerodrome = (aerodrome: Record<string, unknown>) => {
  (global as any).__CONF__ = { aerodrome };
};

describe('modules', () => {
  describe('ppr', () => {
    describe('runways', () => {
      const original = (global as any).__CONF__;

      afterEach(() => {
        (global as any).__CONF__ = original;
      });

      describe('getPprRunwayChoices', () => {
        it('offers one choice per runway type where the aerodrome has several', () => {
          setAerodrome({ runways: LSPL_RUNWAYS });
          expect(getPprRunwayChoices()).toEqual([
            { type: 'A', runways: ['05', '23'] },
            { type: 'G', runways: ['05R', '23L'] },
          ]);
        });

        it('offers none where all runways have one type, or without runways', () => {
          setAerodrome({ runways: { 0: { name: '06', type: 'G' }, 1: { name: '24', type: 'G' } } });
          expect(getPprRunwayChoices()).toEqual([]);
          setAerodrome({ name: 'Langenthal' });
          expect(getPprRunwayChoices()).toEqual([]);
        });
      });

      describe('asksForRunway', () => {
        it('asks where there is a choice, also before the category is known', () => {
          setAerodrome({ runways: LSPL_RUNWAYS, noRunwayIfHelicopter: true });
          expect(asksForRunway('Flugzeug')).toBe(true);
          expect(asksForRunway('Segelflugzeug')).toBe(true);
          expect(asksForRunway(undefined)).toBe(true);
          expect(asksForRunway(null)).toBe(true);
        });

        it.each(['Hubschrauber', 'Eigenbauhubschrauber'])(
          'does not ask for a %s where helicopters choose none, as the movement wizards',
          aircraftCategory => {
            setAerodrome({ runways: LSPL_RUNWAYS, noRunwayIfHelicopter: true });
            expect(asksForRunway(aircraftCategory)).toBe(false);
          }
        );

        it('asks helicopters too where the aerodrome does not exempt them', () => {
          setAerodrome({ runways: LSPL_RUNWAYS });
          expect(asksForRunway('Hubschrauber')).toBe(true);
          setAerodrome({ runways: LSPL_RUNWAYS, noRunwayIfHelicopter: 'true' });
          expect(asksForRunway('Hubschrauber')).toBe(true);
        });

        it('never asks where there is no choice', () => {
          setAerodrome({ runways: { 0: { name: '06', type: 'G' } }, noRunwayIfHelicopter: true });
          expect(asksForRunway('Flugzeug')).toBe(false);
          expect(asksForRunway('Hubschrauber')).toBe(false);
        });
      });

      describe('runwayLabel', () => {
        beforeEach(() => {
          setAerodrome({ runways: LSPL_RUNWAYS });
        });

        it('names the type with the runways of its choice', () => {
          expect(runwayLabel(t, 'A')).toBe('Hartbelag (05/23)');
          expect(runwayLabel(t, 'G')).toBe('Gras (05R/23L)');
        });

        it('names a type without choice (any more) alone, and an unknown one as it is', () => {
          setAerodrome({ runways: { 0: { name: '06', type: 'G' } } });
          expect(runwayLabel(t, 'G')).toBe('Gras');
          expect(runwayLabel(t, 'C')).toBe('C');
        });

        it('has a label for every type it names, in both languages', () => {
          expect(LABELLED_RUNWAY_TYPES).toEqual(Object.keys(de.ppr.runwayTypes));
          expect(LABELLED_RUNWAY_TYPES).toEqual(Object.keys(en.ppr.runwayTypes));
        });
      });

      describe('runwayItems', () => {
        it('has an item per choice, with its label', () => {
          setAerodrome({ runways: LSPL_RUNWAYS });
          expect(runwayItems(t)).toEqual([
            { value: 'A', label: 'Hartbelag (05/23)' },
            { value: 'G', label: 'Gras (05R/23L)' },
          ]);
        });

        it('has none without a choice', () => {
          setAerodrome({ runways: { 0: { name: '06', type: 'G' } } });
          expect(runwayItems(t)).toEqual([]);
        });
      });
    });
  });
});
