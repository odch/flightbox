'use strict';

// Who may read the data of the admin area's reports.

const ADMIN_REQUIRED = 'admin-required';

// Admins of this instance only (/admins/<uid>, resolved by appAuth): never
// the shared guest and kiosk sessions, even with an admin entry, and never a
// caller whose token carries scopes (the central login). A login with read
// access may read the movement list, but not the reports.
function mayReadReports(actor) {
  return Boolean(actor)
    && actor.isAdmin === true
    && actor.isGuest !== true
    && actor.isKiosk !== true
    && !Array.isArray(actor.scopes);
}

module.exports = { mayReadReports, ADMIN_REQUIRED };
