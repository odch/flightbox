// The key of an e-mail address in the database, as in /settings/readAccess:
// the characters keys cannot hold percent-encoded, '%' first, so a key stands
// for exactly one address. The functions (functions/settings/domain/emailKey.js)
// and the database rules (tasks/processFirebaseRules.js) build the same key;
// the address is expected normalized (trimmed, lower-cased).
const EMAIL_KEY_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ['%', '%25'],
  ['.', '%2E'],
  ['#', '%23'],
  ['$', '%24'],
  ['[', '%5B'],
  [']', '%5D'],
  ['/', '%2F'],
];

export function emailKey(email: string): string {
  return EMAIL_KEY_REPLACEMENTS.reduce((key, [from, to]) => key.split(from).join(to), email);
}
