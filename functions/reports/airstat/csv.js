'use strict';

// CSV writer of the airstat report. It writes the bytes the admins' export
// wrote when the browser built the file: every cell neutralized, then
// formatted as csv-stringify 6.9.0 does with only the `delimiter` option.

const DELIMITERS = [',', ';'];

// As src/util/neutralizeCsvValue.ts (formula-injection guard).
function neutralizeCsvValue(value) {
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

// csv-stringify 6.9.0 default casts for the values a database record can
// hold, plus Date, which csv-stringify writes as its timestamp. Anything
// else (bigint, function, symbol) throws instead of guessing.
function castCell(value) {
  if (value === undefined || value === null) {
    return '';
  }
  switch (typeof value) {
    case 'string':
      return value;
    case 'number':
      return String(value);
    case 'boolean':
      return value ? '1' : '';
    case 'object':
      if (value instanceof Date) {
        return String(value.getTime());
      }
      return JSON.stringify(value);
    default:
      throw new TypeError(`Unsupported CSV cell type: ${typeof value}`);
  }
}

// Quoted iff the text holds a quote, the delimiter, LF or CR.
function formatCell(value, delimiter) {
  const text = castCell(neutralizeCsvValue(value));
  if (/["\n\r]/.test(text) || text.includes(delimiter)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function formatRow(row, delimiter) {
  // A string or a keyed record is no valid row here: fail instead of
  // emitting a silently wrong line.
  if (!Array.isArray(row)) {
    throw new TypeError('CSV row must be an array');
  }
  const cells = [];
  for (let i = 0; i < row.length; i++) {
    cells.push(formatCell(row[i], delimiter));
  }
  return cells.join(delimiter) + '\n';
}

// rows: array of arrays, header row included by the caller.
function toCsv(rows, delimiter = ',') {
  if (!DELIMITERS.includes(delimiter)) {
    throw new RangeError('CSV delimiter must be "," or ";"');
  }
  if (!Array.isArray(rows)) {
    throw new TypeError('CSV rows must be an array');
  }
  let csv = '';
  for (const row of rows) {
    csv += formatRow(row, delimiter);
  }
  // Lone surrogates become U+FFFD, as encoding each record to UTF-8 does. A
  // delimiter or LF always separates cells, so one pass over the whole text
  // pairs no surrogates of different cells.
  return csv.toWellFormed();
}

module.exports = { DELIMITERS, toCsv };
