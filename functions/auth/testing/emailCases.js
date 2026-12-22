'use strict';

// Test helper: the e-mail addresses a pilot can sign in with
// (auth/signInEmail.js) and others, for the checks that take the same ones:
// - of a movement, in the function (movements/domain/validateMovement.js)
//   and in the wizards' form (src/components/wizards/validate.tsx);
// - of the profile (account/domain/profile.js), where the web app saves the
//   address of a movement.

const { normalizeEmail } = require('../signInEmail');

// Whether a pilot can sign in with the address, with or without blanks
// around it
const isSignInEmail = email => normalizeEmail(email) !== null;

const ACCEPTED_EMAILS = Object.freeze([
  'pilot@example.com',
  'pilot@mail.ex-ample.co.uk',
  'pilot@verein.swiss',
  'pilot@club.online',
  'o\'neill@example.com',
  'smith&co@example.com',
  'R.Muster@Example.COM',
  'R.Muster@Verein.SWISS',
]);

// [what is wrong with it, address]
const REFUSED_EMAILS = Object.freeze([
  ['without @', 'pilot.example.com'],
  ['with two @', 'pilot@club@example.com'],
  ['without a dot in the domain', 'pilot@example'],
  ['with a top-level domain of one letter', 'pilot@example.c'],
  ['with a digit in the top-level domain', 'pilot@example.c0m'],
  ['with an umlaut', 'pälot@example.com'],
  ['with an umlaut in the domain', 'pilot@zürich.ch'],
  // To a pattern with the flags i and u these two are a k and an s. The
  // sign-in makes a k of the first one; here an address stays as written.
  ['with the Kelvin sign for a K', 'pilot@\u212Aloten.ch'],
  ['with a long s', 'pilot@\u017Fwiss.ch'],
]);

// With one of these a mail program could read several addresses, or another
// one than the check (auth/signInEmail.js)
const REFUSED_CHARACTERS = Object.freeze([',', ';', ':', '"', '<', '>']);

// pilot@example.com with blanks around it, which the sign-in and the
// profile remove and a movement refuses: [where they are, address]
const EMAILS_WITH_BLANKS = Object.freeze([
  ['after a blank', ' pilot@example.com'],
  ['before a blank', 'pilot@example.com '],
  ['before a line break', 'pilot@example.com\n'],
]);

// `text` at the start, in the middle and at the end of each part of an address
const inEveryPlace = text => [
  `${text}pilot@club.ch`, `pi${text}lot@club.ch`, `pilot${text}@club.ch`,
  `pilot@${text}club.ch`, `pilot@cl${text}ub.ch`, `pilot@club${text}.ch`,
  `pilot@club.${text}ch`, `pilot@club.c${text}h`, `pilot@club.ch${text}`,
];

const probes = [
  ...Array.from({ length: 256 }, (_, code) => String.fromCharCode(code)).flatMap(inEveryPlace),
  ...['..', '--', '.-', '-.'].flatMap(inEveryPlace),
  ...Array.from({ length: 63 }, (_, index) => `pilot@club.${'x'.repeat(index + 1)}`),
].flatMap(email => [email, email.toUpperCase()]);

// With an empty part in the domain (pilot@club..ch), but one @ and a proper
// top-level domain
const hasEmptyDomainPart = email => /^[^@]+@(?=\.|.*\.\.)[^@]*\.[a-z]{2,}$/i.test(email);

// Two checks that take the same of these agree on every character (up to
// U+00FF) wherever it stands, on dots and hyphens next to each other and on
// every length of the top-level domain (DNS allows 63 letters), in small
// letters and in capitals.
const PROBED_EMAILS = Object.freeze(probes.filter(email => !hasEmptyDomainPart(email)));

// No sign-in takes these, a movement and the profile always did. Whether
// they go on doing so is left open.
const LEFT_OPEN_EMAILS = Object.freeze(probes.filter(hasEmptyDomainPart));

// Of 254 characters, the most the functions take, and of one more, also with
// blanks around them. The form has no limit of its own.
const LONG_EMAILS = Object.freeze([242, 243]
  .map(length => `${'x'.repeat(length)}@example.com`)
  .flatMap(email => [email, ` ${email} `]));

module.exports = {
  ACCEPTED_EMAILS,
  REFUSED_EMAILS,
  REFUSED_CHARACTERS,
  EMAILS_WITH_BLANKS,
  PROBED_EMAILS,
  LEFT_OPEN_EMAILS,
  LONG_EMAILS,
  inEveryPlace,
  isSignInEmail,
};
