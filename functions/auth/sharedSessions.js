'use strict';

// The fixed Firebase uids of the shared sessions: everyone who signs in with
// the guest or kiosk token gets the same uid (modes/guest_token,
// modes/kiosk_token). A passkey bound to such a uid would sign anybody in as
// that session, so the webauthn functions refuse them. Nobody proved an
// address these sessions set on their user, so getOrCreateVerifiedUser
// (the e-mail code and the central sign-in) moves it off before it signs
// anybody in, and appUserUid finds no app user for it.
const SHARED_SESSION_UIDS = Object.freeze(['guest', 'kiosk']);

const isSharedUid = uid => SHARED_SESSION_UIDS.includes(uid);

module.exports = { SHARED_SESSION_UIDS, isSharedUid };
