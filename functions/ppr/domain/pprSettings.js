'use strict'

const { invalid, isValidEmail, isValidDate } = require('./pprRequest')

const MAX_EMAIL_LENGTH = 254

// How new requests are answered: by an admin, or automatically approved
// with the information for pilots (see pprAnswer.js)
const AnswerMode = {
  MANUAL: 'manual',
  AUTOMATIC: 'automatic'
}
const MAX_PILOT_INFO_LENGTH = 1000
const MAX_RECEIPT_INFO_LENGTH = 1000
const MAX_CLOSURES = 50
const MAX_CLOSURE_REASON_LENGTH = 300
// The largest MTOW limit (kg) of the manual answers
const MAX_MANUAL_MTOW = 1000000

// Days after a request's planned date until the daily cleanup deletes it.
// Without a value nothing is deleted, as for the other retention settings.
// Larger values would push the cleanup's cutoff out of the 'YYYY-MM-DD'
// range its date comparison relies on.
const MAX_RETENTION_DAYS = 3650

// The address new requests are sent to; an empty value removes it.
function normalizeAdminEmail(value) {
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== 'string') {
    throw invalid('Invalid adminEmail')
  }
  const email = value.trim()
  if (email === '') {
    return null
  }
  if (email.length > MAX_EMAIL_LENGTH || !isValidEmail(email)) {
    throw invalid('Invalid email format')
  }
  return email
}

function isValidRetentionDays(value) {
  return Number.isInteger(value) && value > 0 && value <= MAX_RETENTION_DAYS
}

// The retention set by an admin; an empty value removes it.
function normalizeRetentionDays(value) {
  if (value === undefined || value === null || value === '') {
    return null
  }
  if (!isValidRetentionDays(value)) {
    throw invalid(`retentionDays must be a whole number from 1 to ${MAX_RETENTION_DAYS}`)
  }
  return value
}

// An empty value goes back to manual answers
function normalizeAnswerMode(value) {
  if (value === undefined || value === null || value === '') {
    return AnswerMode.MANUAL
  }
  if (value !== AnswerMode.MANUAL && value !== AnswerMode.AUTOMATIC) {
    throw invalid('answerMode must be manual or automatic')
  }
  return value
}

// Anything but a stored 'automatic' means manual answers, so nothing is
// approved by mistake
function answerModeFromStore(stored) {
  return stored === AnswerMode.AUTOMATIC ? AnswerMode.AUTOMATIC : AnswerMode.MANUAL
}

// A text for pilots, trimmed; an empty value removes it
function normalizeText(value, name, maxLength) {
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== 'string') {
    throw invalid(`Invalid ${name}`)
  }
  const text = value.trim()
  if (text === '') {
    return null
  }
  if (text.length > maxLength) {
    throw invalid(`${name} must be at most ${maxLength} characters`)
  }
  return text
}

function textFromStore(stored, maxLength) {
  return typeof stored === 'string' && stored.trim() !== ''
    ? stored.trim().slice(0, maxLength)
    : null
}

// The information for pilots every approval carries: automatic ones as it
// is, an admin's starts from it in the app
function normalizePilotInfo(value) {
  return normalizeText(value, 'pilotInfo', MAX_PILOT_INFO_LENGTH)
}

function pilotInfoFromStore(stored) {
  return textFromStore(stored, MAX_PILOT_INFO_LENGTH)
}

// The information the receipt of a request that waits for an admin carries,
// e.g. whom to call
function normalizeReceiptInfo(value) {
  return normalizeText(value, 'receiptInfo', MAX_RECEIPT_INFO_LENGTH)
}

function receiptInfoFromStore(stored) {
  return textFromStore(stored, MAX_RECEIPT_INFO_LENGTH)
}

function normalizeClosure(closure) {
  if (!closure || typeof closure !== 'object') {
    throw invalid('Invalid closure')
  }
  const { from, to, reason } = closure
  if (!isValidDate(from) || !isValidDate(to)) {
    throw invalid('A closure needs valid from and to dates (YYYY-MM-DD)')
  }
  if (to < from) {
    throw invalid('A closure cannot end before it starts')
  }
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw invalid('A closure needs a reason')
  }
  const text = reason.trim()
  if (text.length > MAX_CLOSURE_REASON_LENGTH) {
    throw invalid(`A closure reason must be at most ${MAX_CLOSURE_REASON_LENGTH} characters`)
  }
  return { from, to, reason: text }
}

// The days requests are rejected for, with the reason; sorted by start
function normalizeClosures(value) {
  if (value === undefined || value === null) {
    return []
  }
  if (!Array.isArray(value)) {
    throw invalid('closures must be a list')
  }
  if (value.length > MAX_CLOSURES) {
    throw invalid(`At most ${MAX_CLOSURES} closures`)
  }
  return value.map(normalizeClosure).sort((a, b) => a.from.localeCompare(b.from))
}

// The database may return a list as an object; closures that aren't valid
// (e.g. changed in the console) are left out
function closuresFromStore(stored) {
  if (!stored || typeof stored !== 'object') {
    return []
  }
  const closures = []
  for (const closure of Object.values(stored)) {
    try {
      closures.push(normalizeClosure(closure))
    } catch (e) {
      // not a valid closure
    }
  }
  return closures.sort((a, b) => a.from.localeCompare(b.from))
}

const NO_MANUAL_ANSWERS = Object.freeze({ helicopters: false, mtowFrom: null, runwayTypes: Object.freeze([]) })

function isValidMtowLimit(value) {
  return Number.isInteger(value) && value > 0 && value <= MAX_MANUAL_MTOW
}

// The runway types the request form offers, in its order (choices from the
// runways port: [{ type, runways }]); none without a runway choice
const choiceTypes = choices => (Array.isArray(choices) ? choices : []).map(choice => choice.type)

// The runway types an admin answers for: types the request form offers,
// each once, in its order. Empty values switch them off.
function normalizeRunwayTypes(value, choices) {
  if (value === undefined || value === null) {
    return []
  }
  const types = choiceTypes(choices)
  if (!Array.isArray(value) || !value.every(type => types.includes(type))) {
    throw invalid('manualAnswers.runwayTypes must be runway types the request form offers')
  }
  return types.filter(type => value.includes(type))
}

// The requests an admin answers also when they are answered automatically:
// those for helicopters, for aircraft from an MTOW (kg, the limit
// included), and for the runway types of runwayTypes, where the request form
// asks for the runway (choices: the runway choices, see pprRequest.js).
// Empty values switch them off.
function normalizeManualAnswers(value, choices = []) {
  if (value === undefined || value === null) {
    return NO_MANUAL_ANSWERS
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('manualAnswers must be an object')
  }
  const { helicopters, mtowFrom, runwayTypes } = value
  if (helicopters !== undefined && helicopters !== null && typeof helicopters !== 'boolean') {
    throw invalid('manualAnswers.helicopters must be true or false')
  }
  const noLimit = mtowFrom === undefined || mtowFrom === null || mtowFrom === ''
  if (!noLimit && !isValidMtowLimit(mtowFrom)) {
    throw invalid(`manualAnswers.mtowFrom must be a whole number from 1 to ${MAX_MANUAL_MTOW}`)
  }
  return {
    helicopters: helicopters === true,
    mtowFrom: noLimit ? null : mtowFrom,
    runwayTypes: normalizeRunwayTypes(runwayTypes, choices)
  }
}

// Values that aren't valid (e.g. changed in the console) are left out, and
// so are runway types the request form no longer offers. The database may
// return a list as an object.
function manualAnswersFromStore(stored, choices = []) {
  if (!stored || typeof stored !== 'object') {
    return NO_MANUAL_ANSWERS
  }
  const storedTypes = stored.runwayTypes && typeof stored.runwayTypes === 'object'
    ? Object.values(stored.runwayTypes)
    : []
  return {
    helicopters: stored.helicopters === true,
    mtowFrom: isValidMtowLimit(stored.mtowFrom) ? stored.mtowFrom : null,
    runwayTypes: choiceTypes(choices).filter(type => storedTypes.includes(type))
  }
}

module.exports = {
  MAX_RETENTION_DAYS,
  AnswerMode,
  MAX_PILOT_INFO_LENGTH,
  MAX_RECEIPT_INFO_LENGTH,
  MAX_CLOSURES,
  MAX_CLOSURE_REASON_LENGTH,
  normalizeAdminEmail,
  isValidRetentionDays,
  normalizeRetentionDays,
  normalizeAnswerMode,
  answerModeFromStore,
  normalizePilotInfo,
  pilotInfoFromStore,
  normalizeReceiptInfo,
  receiptInfoFromStore,
  normalizeClosures,
  closuresFromStore,
  MAX_MANUAL_MTOW,
  normalizeManualAnswers,
  manualAnswersFromStore
}
