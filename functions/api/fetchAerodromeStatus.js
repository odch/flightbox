'use strict';

const nonEmpty = value => typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/**
 * Who set the status, as the public answer names them: the name stored with
 * the status (first and last name of the admin's profile), else the stored
 * `by` when it is a name. Never the uid (`by` when the login had no display
 * name) nor an e-mail address (`by` of older records); null then.
 */
const publicAuthor = status => {
  const name = [nonEmpty(status.firstname), nonEmpty(status.lastname)].filter(Boolean).join(' ');
  if (name !== '') {
    return name;
  }
  const by = nonEmpty(status.by);
  if (by === null || by === nonEmpty(status.uid) || by.includes('@')) {
    return null;
  }
  return by;
};

/**
 * The current aerodrome status for the public API (GET /v1/aerodrome/status,
 * no login): status, message, time and who set it by name. The uid and
 * e-mail address stored with the status stay in the database, which only
 * admins read.
 */
const fetchAerodromeStatus = async firebase => {
  const snapshot = await firebase.ref('/status')
    .orderByChild('timestamp')
    .limitToLast(1)
    .once('value')
  const map = snapshot.val()
  const arr = map ? Object.values(map) : []

  if (arr.length > 0) {
    const status = arr[0]
    const response = {
      status: status.status,
      last_update_date: new Date(status.timestamp).toISOString(),
      message: status.details
    }
    const author = publicAuthor(status)
    if (author !== null) {
      response.last_update_by = author
    }
    return response
  }

  return {}
}

module.exports = fetchAerodromeStatus
