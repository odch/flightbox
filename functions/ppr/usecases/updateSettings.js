'use strict'

const {
  normalizeAdminEmail,
  normalizeRetentionDays,
  normalizeAnswerMode,
  normalizePilotInfo,
  normalizeReceiptInfo,
  normalizeClosures,
  normalizeManualAnswers
} = require('../domain/pprSettings')
const getSettings = require('./getSettings')

/**
 * Update the given PPR settings, leaving the others as they are:
 * - adminEmail: the address new requests are sent to (empty removes it)
 * - retentionDays: days after the planned date until requests are deleted
 *   (empty removes it, so nothing is deleted)
 * - answerMode: 'manual' or 'automatic' (empty goes back to manual)
 * - pilotInfo: the information for pilots every approval carries, as it is
 *   or as an admin's starting point (empty removes it)
 * - closures: [{ from, to, reason }], the days requests are rejected for
 * - manualAnswers: { helicopters, mtowFrom, runwayTypes }, the requests an
 *   admin answers also with automatic answers (empty switches them off);
 *   runwayTypes of the runways the request form offers
 * - receiptInfo: the text the receipt of a request that waits for an admin
 *   carries (empty removes it)
 * Everything is validated, then written at once.
 *
 * @param {Object} deps - { settings, runways }
 * @param {Object} input - { adminEmail?, retentionDays?, answerMode?, pilotInfo?, closures?, manualAnswers?,
 *   receiptInfo? }
 * @returns {Promise<Object>} all settings, as getSettings returns them
 */
async function updateSettings({ settings, runways }, input) {
  const changes = {}

  if ('adminEmail' in input) {
    changes.adminEmail = normalizeAdminEmail(input.adminEmail)
  }

  if ('retentionDays' in input) {
    changes.retentionDays = normalizeRetentionDays(input.retentionDays)
  }

  if ('answerMode' in input) {
    changes.answerMode = normalizeAnswerMode(input.answerMode)
  }

  if ('pilotInfo' in input) {
    changes.pilotInfo = normalizePilotInfo(input.pilotInfo)
  }

  if ('closures' in input) {
    changes.closures = normalizeClosures(input.closures)
  }

  if ('receiptInfo' in input) {
    changes.receiptInfo = normalizeReceiptInfo(input.receiptInfo)
  }

  if ('manualAnswers' in input) {
    changes.manualAnswers = normalizeManualAnswers(input.manualAnswers, runways.getRunwayChoice().choices)
  }

  // In one write: e.g. automatic answers never apply without the aircraft
  // an admin answers that come with them
  if (Object.keys(changes).length > 0) {
    await settings.saveSettings(changes)
  }

  return getSettings({ settings, runways })
}

module.exports = updateSettings
