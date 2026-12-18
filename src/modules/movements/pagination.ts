import dates from '../../util/dates';

export function toOrderKey(createdBy: string, negativeTimestamp: number) {
  return `${createdBy}_${9999999999999 - negativeTimestamp * -1}`
}

// The newest time the list API accepts (functions/movements/domain/
// listQuery.js MAX_TIME_MS): the order keys keep their 13 digits.
export const MAX_TIME_MS = 8999999999999;

interface DateFilter {
  date: {
    start: string | null;
    end: string | null;
  };
}

// The date filter as a span of the list API (both bounds inclusive, ms):
// from the start of the first local day to the end of the last, within
// [0, MAX_TIME_MS]. null for an empty period (start after end, or a period
// wholly outside these bounds): today it gave an empty database range and an
// empty list, the server would refuse it with a 400.
export function filterSpan(filter: DateFilter): {from: number, to: number} | null {
  const from = Math.max(0, -dates.negativeTimestampStartOfDay(filter.date.start as string));
  const to = Math.min(MAX_TIME_MS, -dates.negativeTimestampEndOfDay(filter.date.end as string));
  return from > to ? null : {from, to};
}
