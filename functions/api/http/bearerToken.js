'use strict';

// The token of an `Authorization: Bearer <token>` header; the scheme is
// case-insensitive (RFC 7235). Null for a missing header, another scheme
// or a raw token. Shared by appAuth.js and the sign-out of an instance
// session (sessions/http/signOutRoutes.js).
function bearerToken(header) {
  const match = /^bearer\s+(\S+)\s*$/i.exec(header || '');
  return match ? match[1] : null;
}

module.exports = { bearerToken };
