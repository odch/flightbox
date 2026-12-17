'use strict';

// The fixed Firebase uids of the shared sessions: everyone who signs in with
// the guest or kiosk token gets the same uid (modes/guest_token,
// modes/kiosk_token). A passkey bound to such a uid would sign anybody in as
// that session, so the webauthn functions refuse them.
const SHARED_SESSION_UIDS = Object.freeze(['guest', 'kiosk']);

const isSharedUid = uid => SHARED_SESSION_UIDS.includes(uid);

module.exports = { SHARED_SESSION_UIDS, isSharedUid };
