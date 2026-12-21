const { getDatabase } = require('firebase-admin/database')
const { postPrepopulatedForm } = require('./fetchFromCustoms')
const { buildCustomsPayload } = require('./buildCustomsPayload')
const { isAdmin } = require('../http/appAuth')
const { buildMovementPolicy, isOwnerOrAdmin } = require('../../movements/domain')
const { loggableUid } = require('../sessionIdentity')

// POST /customs/prepopulated-forms (also under /api): the customs form of a
// stored movement, prepopulated in the customs declaration app. Legacy style
// of functions/api (plain-text answers of fbAuthExcludingShared, {error}
// bodies), as before it moved here.

const PATHS = ['/customs/prepopulated-forms', '/api/customs/prepopulated-forms']

// The characters of push keys. Anything else is no movement the app
// created: 404 without a read.
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/

const NOT_FOUND = { error: 'Movement not found' }

// POST {movementType, movementKey}: builds the customs form of a stored
// movement and posts it to the customs app. Only the movement's owner or an
// admin may (anyone where access is shared, as for the movement itself);
// for anyone else, and for no such movement, 404, so a key tells nothing.
//
// The only accepted input is a reference to an existing movement. The
// outbound payload is built server-side from stored data (see
// buildCustomsPayload), so the caller cannot inject arbitrary content into
// the trusted customs integration.
function prepopulatedFormHandler({ config, db = getDatabase, post = postPrepopulatedForm }) {
  // Built on first use: a config without the policy fields answers 500
  // (logged) on this route only, never a default.
  let policy = null
  return async (req, res) => {
    try {
      const { movementType, movementKey } = req.body || {}
      if ((movementType !== 'departure' && movementType !== 'arrival') || typeof movementKey !== 'string' || !movementKey) {
        return res.status(400).send({ error: 'movementType (departure|arrival) and movementKey are required' })
      }
      policy = policy || buildMovementPolicy(config)
      if (!MOVEMENT_KEY.test(movementKey)) {
        return res.status(404).send(NOT_FOUND)
      }

      const database = db()
      // As the write rule: /admins/<uid> and the token's e-mail, which owns
      // movements only when verified (an unproven address may be another
      // pilot's).
      const actor = {
        uid: req.fbUserId,
        email: req.fbUserEmail || null,
        emailVerified: req.fbUserEmailVerified === true,
        isAdmin: await isAdmin(database, req.fbUserId),
      }
      const payload = await buildCustomsPayload(database, movementType, movementKey, {
        mayUse: movement => isOwnerOrAdmin({ actor, movement, policy }),
      })
      if (!payload) {
        return res.status(404).send(NOT_FOUND)
      }

      // The uid, type and key only: never the e-mail or movement values.
      console.info(`Customs prepopulated form requested by ${loggableUid(req.fbUserId)} for ${movementType}/${movementKey}`)

      const result = await post(database, payload)
      if (!result) {
        return res.status(503).send({ error: 'Customs declaration app not configured' })
      }

      res.status(200).send(result)
    } catch (e) {
      console.error('Failed to post prepopulated form to customs', e)
      res.status(500).send({ error: 'Failed to post prepopulated form to customs' })
    }
  }
}

// Signed-in users that are not guest or kiosk (fbAuthExcludingShared of
// `legacyAuth`, required: the composition's createFbAuth, see
// functions/api/index.js).
function registerPrepopulatedFormRoute(app, config, { legacyAuth, ...deps } = {}) {
  if (!legacyAuth || typeof legacyAuth.fbAuthExcludingShared !== 'function') {
    throw new Error('registerPrepopulatedFormRoute needs legacyAuth (fbAuth.js createFbAuth)')
  }
  app.post(PATHS, legacyAuth.fbAuthExcludingShared, prepopulatedFormHandler({ config, ...deps }))
}

module.exports = { registerPrepopulatedFormRoute, prepopulatedFormHandler, PATHS }
