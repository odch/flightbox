'use strict';

// The text admins show at the top of the help page, e.g. whom pilots can
// contact while the app is new. Plain text: the app keeps its line breaks
// and links e-mail addresses and phone numbers. The admin form has the same
// limit (src/components/HelpTextForm/HelpTextForm.tsx).
const MAX_HELP_TEXT_LENGTH = 2000;

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  REQUIRED: 'required',
  NOT_A_STRING: 'not-a-string',
  TOO_LONG: 'too-long',
});

const invalidText = reason => ({ validationErrors: [{ field: 'text', reason }] });

/**
 * The text of a PUT body {text}: trimmed, with line breaks as \n. An empty
 * text or null removes it. Returns {text: string|null} or
 * {validationErrors: [{field, reason}]}.
 */
function helpTextOf(body) {
  if (!Object.prototype.hasOwnProperty.call(body, 'text')) {
    return invalidText(REASONS.REQUIRED);
  }
  const { text } = body;
  if (text === null) {
    return { text: null };
  }
  if (typeof text !== 'string') {
    return invalidText(REASONS.NOT_A_STRING);
  }
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (normalized.length > MAX_HELP_TEXT_LENGTH) {
    return invalidText(REASONS.TOO_LONG);
  }
  return { text: normalized === '' ? null : normalized };
}

// The stored text as the app shows it, null if there is none. A text
// changed in the console may be longer; it is cut to the limit.
function helpTextFromStore(stored) {
  if (typeof stored !== 'string') {
    return null;
  }
  const text = stored.trim();
  return text === '' ? null : text.slice(0, MAX_HELP_TEXT_LENGTH);
}

module.exports = { MAX_HELP_TEXT_LENGTH, REASONS, helpTextOf, helpTextFromStore };
