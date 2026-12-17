'use strict';

// E-mail addresses as keys of the Realtime Database, as in
// /settings/readAccess. Keys must not contain . # $ [ ] /, which the local
// part of an address may: each becomes its percent code, % first, so two
// addresses never share a key. The database rules build the same key from
// auth.token.email (EMAIL_KEY_OF_TOKEN in tasks/processFirebaseRules.js);
// hasReadAccess (settings/adapters/rtdbReadAccessStore.js) builds it from
// the normalized address, for the movement API and GET /users/me/session.
const EMAIL_KEY_REPLACEMENTS = Object.freeze([
  Object.freeze(['%', '%25']),
  Object.freeze(['.', '%2E']),
  Object.freeze(['#', '%23']),
  Object.freeze(['$', '%24']),
  Object.freeze(['[', '%5B']),
  Object.freeze([']', '%5D']),
  Object.freeze(['/', '%2F']),
]);

const replaceAll = (text, from, to) => text.split(from).join(to);

// The key of an address as the sign-in normalizes it (trimmed, lower-cased)
function emailKey(email) {
  return EMAIL_KEY_REPLACEMENTS.reduce((key, [from, to]) => replaceAll(key, from, to), email);
}

// The address of a key: the codes back, % last
function emailOfKey(key) {
  return EMAIL_KEY_REPLACEMENTS.reduceRight((email, [from, to]) => replaceAll(email, to, from), key);
}

module.exports = { EMAIL_KEY_REPLACEMENTS, emailKey, emailOfKey };
