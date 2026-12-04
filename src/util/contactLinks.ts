/**
 * A part of a text: plain text, or an e-mail address or phone number in it
 * with its link (mailto:, tel:). The text of every part is as typed.
 */
export type ContactPart =
  | {type: 'text'; text: string}
  | {type: 'email' | 'phone'; text: string; href: string};

interface Found {
  index: number;
  end: number;
  part: ContactPart;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

// + or 0 first (international or Swiss notation), then digits, in groups
// apart by one space (also a non-breaking one), slash or hyphen, and
// optionally the (0) after the country code: 079 123 45 67,
// +41 79 123 45 67, +41 (0)79 123 45 67, 0041 79 123 45 67, 079/123 45 67
const PHONE = /[+0]\d*(?: ?\(0\))?(?:[   /-]?\d)+/g;

// Fewer digits are rather dates, times or frequencies, more no phone number
// (at most 15 digits, E.164)
const MIN_PHONE_DIGITS = 9;
const MAX_PHONE_DIGITS = 15;

// A phone number does not start inside a word or another number
const WORD_CHAR = /\w/;

function phoneHref(text: string): string | null {
  const digits = text.replace('(0)', '').replace(/\D/g, '');
  if (digits.length < MIN_PHONE_DIGITS || digits.length > MAX_PHONE_DIGITS) {
    return null;
  }
  return `tel:${text.startsWith('+') ? '+' : ''}${digits}`;
}

// Without String.prototype.matchAll, which older browsers lack
function eachMatch(text: string, pattern: RegExp, handle: (match: string, index: number) => void) {
  const regex = new RegExp(pattern.source, 'g');
  let match = regex.exec(text);
  while (match !== null) {
    handle(match[0], match.index);
    match = regex.exec(text);
  }
}

function findContacts(text: string): Found[] {
  const found: Found[] = [];
  eachMatch(text, EMAIL, (email, index) => {
    found.push({index, end: index + email.length, part: {type: 'email', text: email, href: `mailto:${email}`}});
  });
  eachMatch(text, PHONE, (phone, index) => {
    const end = index + phone.length;
    // Digits of an e-mail address, or of a word or number
    if (found.some(other => index < other.end && end > other.index)
      || (index > 0 && WORD_CHAR.test(text.charAt(index - 1)))) {
      return;
    }
    const href = phoneHref(phone);
    if (href) {
      found.push({index, end, part: {type: 'phone', text: phone, href}});
    }
  });
  return found.sort((a, b) => a.index - b.index);
}

/**
 * The text in parts, with the e-mail addresses and phone numbers in it as
 * parts of their own, to show them as links. For texts admins write, such
 * as the help text.
 */
export function splitContacts(text: string): ContactPart[] {
  const parts: ContactPart[] = [];
  let position = 0;
  findContacts(text).forEach(({index, end, part}) => {
    if (index > position) {
      parts.push({type: 'text', text: text.slice(position, index)});
    }
    parts.push(part);
    position = end;
  });
  if (position < text.length) {
    parts.push({type: 'text', text: text.slice(position)});
  }
  return parts;
}
