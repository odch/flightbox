'use strict';

// The masking of the app's movement list (src/util/masking.ts), line by
// line, so that the server can mask the contact data of others where the
// project sets maskContactInformation and the app's own masking of the
// answer changes nothing. Its quirks are kept on purpose (a domain without
// a dot gets '.undefined', sub-domains lose everything after the first
// dot): src/util/masking.parity.spec.js compares both. Pure.

function maskText(text) {
  if (!text) {
    return text;
  }
  if (text.length < 3) {
    return '*'.repeat(text.length);
  }
  return text[0] + '*'.repeat(text.length - 2) + text.slice(-1);
}

function maskEmail(email) {
  if (!email) {
    return email;
  }
  if (!email.includes('@')) {
    return maskText(email);
  }
  const [localPart, domain] = email.split('@');
  const maskedLocal = maskText(localPart);
  const [domainName, tld] = domain.split('.');
  const maskedDomain = `${maskText(domainName)}.${tld}`;
  return `${maskedLocal}@${maskedDomain}`;
}

function maskPhone(phone) {
  if (!phone) {
    return phone;
  }
  const visibleDigits = 2;
  // The app throws for a single character ('*'.repeat(-1)); masked wholly
  // here, as nothing would be left to show.
  if (phone.length < visibleDigits) {
    return '*'.repeat(phone.length);
  }
  const maskedLength = phone.length - visibleDigits;
  return '*'.repeat(maskedLength) + phone.slice(-visibleDigits);
}

module.exports = { maskEmail, maskPhone, maskText };
