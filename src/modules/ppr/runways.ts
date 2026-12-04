import objectToArray from '../../util/objectToArray';
import getRunwayChoices from '../../util/runwayChoices';
import { isHelicopter } from '../../util/aircraftCategories';

export interface RunwayChoice {
  // The runway type (aerodrome.runways[].type): 'A' asphalt, 'G' grass
  type: string;
  // The names of its runways, e.g. ['05R', '23L']
  runways: string[];
}

// The types ppr.runwayTypes has a label for; others are shown as they are
export const LABELLED_RUNWAY_TYPES = ['A', 'G'];

type Translate = (key: string, options?: any) => string;

// The runways a request lets the pilot choose from, where the aerodrome has
// runways of more than one type, e.g. Langenthal with the asphalt runway
// 05/23 and the grass runway 05R/23L: one choice per type. None elsewhere.
// The functions take the same (tasks/generatePprConfig.js).
export function getPprRunwayChoices(): RunwayChoice[] {
  const runways = __CONF__.aerodrome && __CONF__.aerodrome.runways;
  return getRunwayChoices(runways ? objectToArray(runways) : []);
}

// Where there is a choice, the form asks for the runway, except for
// helicopters where the aerodrome asks them for none (noRunwayIfHelicopter),
// as the movement wizards do. The category decides, as on the server: the
// request requires one, so the registration needs no guessing.
export function asksForRunway(aircraftCategory?: string | null): boolean {
  if (getPprRunwayChoices().length === 0) {
    return false;
  }
  return !(__CONF__.aerodrome.noRunwayIfHelicopter === true && !!aircraftCategory && isHelicopter(aircraftCategory));
}

// The label of a runway type, e.g. 'Gras', or the type as it is when it has
// none (runwaySurface in functions/ppr/adapters/runwayLabels.js)
export function runwaySurface(t: Translate, runwayType: string): string {
  return LABELLED_RUNWAY_TYPES.includes(runwayType) ? t(`ppr.runwayTypes.${runwayType}`) : runwayType;
}

// The runway as the app and the emails show it (runwayLabel in
// functions/ppr/adapters/runwayLabels.js): the label of its type with the
// names of its runways, e.g. 'Gras (05R/23L)'. Without such a choice (any
// more), the type alone.
export function runwayLabel(t: Translate, runwayType: string): string {
  const surface = runwaySurface(t, runwayType);
  const choice = getPprRunwayChoices().find(candidate => candidate.type === runwayType);
  return choice ? `${surface} (${choice.runways.join('/')})` : surface;
}

// The items of the form's runway field
export function runwayItems(t: Translate): { value: string; label: string }[] {
  return getPprRunwayChoices().map(choice => ({ value: choice.type, label: runwayLabel(t, choice.type) }));
}
