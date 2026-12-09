import {MatchRow, RowFilter} from '../../modules/movementDetections/types';

export interface RowEntry {
  id: string;
  row: MatchRow;
}

export type FilterCounts = Record<RowFilter, number>;

export const FILTERS: RowFilter[] = ['open', 'in_clarification', 'done', 'matching', 'all'];

export const matchesFilter = (row: MatchRow, filter: RowFilter): boolean => {
  switch (filter) {
    case 'open':
      return row.status === 'open';
    case 'in_clarification':
      return row.status === 'in_clarification';
    case 'done':
      return row.status === 'done';
    case 'matching':
      return row.kind === 'matched';
    case 'all':
      return true;
    default:
      return false;
  }
};

const compareEntries = (a: RowEntry, b: RowEntry) => {
  const timeA = a.row.sortTime || '';
  const timeB = b.row.sortTime || '';
  if (timeA !== timeB) {
    return timeA < timeB ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

export const sortedRows = (rows: Record<string, MatchRow> | undefined | null): RowEntry[] =>
  Object.keys(rows || {})
    .map(id => ({id, row: rows![id]}))
    .filter(entry => entry.row && typeof entry.row === 'object')
    .sort(compareEntries);

export const filterRows = (
  rows: Record<string, MatchRow> | undefined | null,
  filter: RowFilter
): RowEntry[] => sortedRows(rows).filter(entry => matchesFilter(entry.row, filter));

export const filterCounts = (rows: Record<string, MatchRow> | undefined | null): FilterCounts => {
  const entries = sortedRows(rows);
  const counts = {} as FilterCounts;
  FILTERS.forEach(filter => {
    counts[filter] = entries.filter(entry => matchesFilter(entry.row, filter)).length;
  });
  return counts;
};
