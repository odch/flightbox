'use strict';

// The flags the web app needs at sign-in (GET /users/me/session), from the
// login record /logins/<uid>, which is set by hand in the console, and from
// the read-access list /settings/readAccess.
//
// `admin` is the flag the app shows its admin UI by (/logins/<uid>/admin).
// The rights of the functions and the database rules come from
// /admins/<uid> instead (appAuth.isAdmin, IS_ADMIN of the rules). Both are
// kept as they are: the flag only decides what the app shows, every admin
// route checks /admins.

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Pure. Whether the project has personal logins (loginForm 'email'), the
 * only kind for which the read-access list counts. A missing config (the
 * functions without a generated one) has none: fail closed.
 */
function personalLoginsOf(config) {
  return isObject(config) && config.loginForm === 'email';
}

/**
 * Pure. Whether the read-access list is to be checked for the actor (of
 * appAuth): a personal login with a verified address, never the shared
 * guest or kiosk session, whatever address its user carries.
 */
function mayHaveReadAccess(actor, personalLogins) {
  return personalLogins === true
    && actor.emailVerified === true
    && actor.isGuest !== true
    && actor.isKiosk !== true
    && typeof actor.email === 'string'
    && actor.email !== '';
}

/**
 * Pure. The five session flags, always booleans, from the stored login
 * record (anything that is no object counts as none) and whether the
 * login's address is on the read-access list:
 *   admin, movementDetectionVisible  only when set to true;
 *   links, hintsDismissable          unless set to false;
 *   readAccess                       only when `listed` is true.
 */
function sessionFlagsOf(storedLogin, listed) {
  const login = isObject(storedLogin) ? storedLogin : {};
  return {
    admin: login.admin === true,
    readAccess: listed === true,
    links: login.links !== false,
    hintsDismissable: login.hintsDismissable !== false,
    movementDetectionVisible: login.movementDetectionVisible === true,
  };
}

module.exports = { personalLoginsOf, mayHaveReadAccess, sessionFlagsOf };
