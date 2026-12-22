'use strict';

const { isoUtcToLocal } = require('../../functions/reports/airstat/zurichTime');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 3600 * 1000;
const MAX_ADSB_DAYS = 5;

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

const isoOfMs = ms => new Date(ms).toISOString();

// Zurich calendar date (YYYY-MM-DD) of an epoch in seconds.
function localDateOf(epochS) {
  return isoUtcToLocal(isoOfMs(Math.round(epochS * 1000))).date;
}

function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) {
    return false;
  }
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && isoOfMs(ms).slice(0, 10) === value;
}

// Last millisecond of the Zurich day `date` (UTC ms). Zurich midnight is
// 22:00Z in summer and 23:00Z in winter.
function endOfLocalDayMs(date) {
  for (const hour of ['22', '23']) {
    const ms = Date.parse(`${date}T${hour}:00:00.000Z`);
    if (isoUtcToLocal(isoOfMs(ms)).date !== date) {
      return ms - 1;
    }
  }
  throw new RangeError(`Cannot find the end of local day ${date}`);
}

function addDays(date, days) {
  return isoOfMs(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).slice(0, 10);
}

// Whether OGN events of local day `date` may still be fetched: the day
// ended less than maxAgeH hours ago (or has not ended yet).
const ognFetchable = (date, now, maxAgeH) => endOfLocalDayMs(date) >= now - maxAgeH * 3600 * 1000;

/**
 * The days a run without --date processes. ADS-B: the previous UTC day.
 * OGN: yesterday and today (Zurich), as far as they are fetchable. The API
 * replaces only the detections inside the window an OGN fetch covers (the
 * last maxAgeH hours of the day), so the fetches of the runs add up: a day
 * is complete once some run fetched it within maxAgeH hours after its end,
 * whenever the runs start.
 */
function defaultDates(source, now, maxAgeH) {
  if (source === 'adsb') {
    return [isoOfMs(now - DAY_MS).slice(0, 10)];
  }
  if (source === 'ogn') {
    const today = isoUtcToLocal(isoOfMs(now)).date;
    return [addDays(today, -1), today].filter(date => ognFetchable(date, now, maxAgeH));
  }
  throw new UsageError(`unknown source: ${source}`);
}

function checkDate(value) {
  if (!isValidDate(value)) {
    throw new UsageError(`invalid date: ${JSON.stringify(value)} (expected YYYY-MM-DD)`);
  }
  return value;
}

// Returns the list of dates to process; throws UsageError (exit code 2).
function parseDateArg(arg, { source, now, maxAgeH }) {
  if (arg === undefined || arg === null || arg === '') {
    return defaultDates(source, now, maxAgeH);
  }
  if (typeof arg !== 'string') {
    throw new UsageError('invalid date argument');
  }
  if (source === 'adsb' && arg.includes(',')) {
    // A list of days, e.g. the days the plan job found due.
    const dates = [...new Set(arg.split(',').map(checkDate))].sort();
    if (dates.length > MAX_ADSB_DAYS) {
      throw new UsageError(`at most ${MAX_ADSB_DAYS} days per run`);
    }
    return dates;
  }
  const parts = arg.split('..');
  if (parts.length > 2) {
    throw new UsageError(`invalid date range: ${JSON.stringify(arg)}`);
  }
  if (source === 'adsb') {
    const from = checkDate(parts[0]);
    const to = checkDate(parts.length === 2 ? parts[1] : parts[0]);
    if (to < from) {
      throw new UsageError(`date range ends before it starts: ${arg}`);
    }
    const dates = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      dates.push(date);
      if (dates.length > MAX_ADSB_DAYS) {
        throw new UsageError(`at most ${MAX_ADSB_DAYS} days per run`);
      }
    }
    return dates;
  }
  if (source === 'ogn') {
    if (parts.length !== 1) {
      throw new UsageError('OGN takes a single date, not a range');
    }
    const date = checkDate(parts[0]);
    const today = isoUtcToLocal(isoOfMs(now)).date;
    if (date > today) {
      throw new UsageError(`date is in the future: ${date}`);
    }
    if (!ognFetchable(date, now, maxAgeH)) {
      throw new UsageError(`OGN data older than ${maxAgeH} h cannot be fetched`);
    }
    return [date];
  }
  throw new UsageError(`unknown source: ${source}`);
}

module.exports = {
  UsageError,
  MAX_ADSB_DAYS,
  localDateOf,
  isValidDate,
  endOfLocalDayMs,
  addDays,
  defaultDates,
  parseDateArg,
};
