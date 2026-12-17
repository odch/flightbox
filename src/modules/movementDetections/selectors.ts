import moment from 'moment-timezone';
import dates from '../../util/dates';
import {MatchRow, MovementDetectionsState, MovementRef} from './types';

// Imported by the movements and wizard sagas: keep this file free of
// imports from other modules (no barrel cycles).

export const addDays = (date: string, days: number): string =>
  moment.tz(date, 'Europe/Zurich').add(days, 'day').format('YYYY-MM-DD');

// Yesterday in local time: the ADS-B data of a day is complete the next
// morning.
export const defaultDate = (): string => addDays(dates.localDate(), -1);

export const movementDetectionsSelector = (state: any): MovementDetectionsState | undefined =>
  state.movementDetections;

export const rowSelector = (state: any, rowId: string): MatchRow | undefined => {
  const md = movementDetectionsSelector(state);
  const rows = md && md.day.data && md.day.data.match && md.day.data.match.rows;
  return rows ? rows[rowId] : undefined;
};

// The movement that "edit movement" opens for a row: its movement, or the
// first arrival of a tow plane row.
export const editTargetOf = (row: MatchRow | undefined): MovementRef | null => {
  if (!row) {
    return null;
  }
  if (row.movement) {
    return row.movement;
  }
  const movements = row.movements
    ? Object.keys(row.movements).sort().map(key => row.movements![key])
    : [];
  return movements.find(movement => movement.type === 'arrival') || null;
};

// Where the wizard's finish button leads: back to the operator check when
// the wizard just saved the movement that was started from there, else to
// the start page as before.
export const finishPathSelector = (state: any): string | null => {
  const md = movementDetectionsSelector(state);
  const rt = md ? md.returnTo : null;
  if (rt && rt.key && state.ui && state.ui.wizard && state.ui.wizard.itemKey === rt.key) {
    return rt.path;
  }
  return null;
};
