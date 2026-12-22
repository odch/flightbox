'use strict';

const requestHelper = require('../../util/requestHelper');
const { getDatabase } = require('firebase-admin/database')

const expectedToken = async () => (await getDatabase()
  .ref('/settings/kioskAccessToken')
  .once('value')).val();

// Validates synchronously, as the static mode does, so a missing token
// throws a ClientError the dispatcher answers 400; a failing read rejects
// (the dispatcher answers 500). Both used to be lost in an async Promise
// executor, so the request never ended.
module.exports = req => {
  const receivedToken = requestHelper.requireBodyProperty(req, 'token');
  return expectedToken().then(expected => (
    receivedToken && receivedToken === expected ? 'kiosk' : null
  ));
};
