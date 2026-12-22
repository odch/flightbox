'use strict';

// The login's scope for the pilot app's profile endpoint (odch/flightbox-app,
// services/login PILOT_PROFILE_SCOPE). With it an access token is for that
// endpoint, and the ID token issued with it carries the e-mail claims.
const PILOT_PROFILE_SCOPE = 'pilot-profile:read';

/** Pure. Whether the scope of a token response has PILOT_PROFILE_SCOPE. */
const hasPilotProfileScope = scope => String(scope || '').split(' ').includes(PILOT_PROFILE_SCOPE);

module.exports = { PILOT_PROFILE_SCOPE, hasPilotProfileScope };
