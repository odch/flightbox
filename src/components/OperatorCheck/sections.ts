import {MatchRow} from '../../modules/movementDetections/types';

export interface RowEntry {
  id: string;
  row: MatchRow;
}

export type SectionName = 'todo' | 'waiting' | 'matching' | 'closed' | 'notDetected';

// In the order they are shown, what needs work first
export const SECTIONS: SectionName[] = ['todo', 'waiting', 'matching', 'closed', 'notDetected'];

// Every row is in exactly one section, so that the counts of the sections
// add up to the rows of the day.
export const sectionOf = (row: MatchRow): SectionName => {
  if (row.kind === 'matched') {
    return 'matching';
  }
  if (row.kind === 'not_detected') {
    return 'notDetected';
  }
  if (row.kind === 'superseded') {
    return 'closed';
  }
  if (row.status === 'open') {
    return 'todo';
  }
  return row.status === 'in_clarification' ? 'waiting' : 'closed';
};

const compareEntries = (a: RowEntry, b: RowEntry) => {
  const timeA = a.row.sortTime || '';
  const timeB = b.row.sortTime || '';
  if (timeA !== timeB) {
    return timeA < timeB ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

export const rowsBySection = (
  rows: Record<string, MatchRow> | undefined | null
): Record<SectionName, RowEntry[]> => {
  const result: Record<SectionName, RowEntry[]> = {
    todo: [], waiting: [], matching: [], closed: [], notDetected: [],
  };
  Object.keys(rows || {})
    .map(id => ({id, row: rows![id]}))
    .filter(entry => entry.row && typeof entry.row === 'object')
    .sort(compareEntries)
    .forEach(entry => result[sectionOf(entry.row)].push(entry));
  return result;
};
