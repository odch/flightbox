'use strict'

const {
  isValidRetentionDays,
  answerModeFromStore,
  pilotInfoFromStore,
  receiptInfoFromStore,
  closuresFromStore,
  manualAnswersFromStore
} = require('../domain/pprSettings')

/**
 * The PPR settings, for the admin area. Stored values that aren't valid are
 * reported the way they are used: an invalid retention as null (the cleanup
 * ignores it), anything but 'automatic' as manual answers, invalid closures
 * not at all, and so are invalid parts of the manual answers.
 *
 * @param {Object} deps - { settings, runways }
 * @returns {Promise<{adminEmail: string|null, retentionDays: number|null,
 *   answerMode: string, pilotInfo: string|null,
 *   closures: Array<{from: string, to: string, reason: string}>,
 *   manualAnswers: {helicopters: boolean, mtowFrom: number|null, runwayTypes: string[]},
 *   receiptInfo: string|null}>}
 */
async function getSettings({ settings, runways }) {
  const [adminEmail, retentionDays, answerSettings] = await Promise.all([
    settings.getAdminEmail(),
    settings.getRetentionDays(),
    settings.getAnswerSettings()
  ])
  return {
    adminEmail,
    retentionDays: isValidRetentionDays(retentionDays) ? retentionDays : null,
    answerMode: answerModeFromStore(answerSettings.answerMode),
    pilotInfo: pilotInfoFromStore(answerSettings.pilotInfo),
    closures: closuresFromStore(answerSettings.closures),
    // Runway types only where the request form offers them
    manualAnswers: manualAnswersFromStore(answerSettings.manualAnswers, runways.getRunwayChoice().choices),
    receiptInfo: receiptInfoFromStore(answerSettings.receiptInfo)
  }
}

module.exports = getSettings
