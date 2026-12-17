const moment = require('moment')

// Server-side reconstruction of the customs "prepopulated form" payload.
//
// This used to be built on the client and forwarded verbatim to the trusted
// customs integration, which let any caller submit arbitrary declarations. The
// payload is now built here from the stored movement, so the only client input
// is a reference (movementType + movementKey); everything sent onward comes
// from trusted database data.

const TIMEZONE = 'Europe/Zurich'

const MOVEMENT_PATHS = {
  departure: 'departures',
  arrival: 'arrivals',
}

// The characters of push keys; anything else is no movement the app created,
// and no database path is built from it.
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/

// The aerodrome is looked up by the stored, free-text location only when it
// looks like a code, so no database path is built from anything else.
const AERODROME_CODE = /^[A-Z0-9]{2,10}$/

const getCustomsAircraftType = (aircraftCategory) => {
  if (['Hubschrauber', 'Eigenbauhubschrauber'].includes(aircraftCategory)) {
    return 'helicopter'
  }
  return 'airplane'
}

const parseDuration = (duration) => {
  const [hours, minutes] = String(duration || '').split(':')
  return { hours: parseInt(hours, 10) || 0, minutes: parseInt(minutes, 10) || 0 }
}

// The movement stores a single ISO-UTC `dateTime`; the client presents it as a
// local date + time (the aerodrome runs on Europe/Zurich). Reproduce that split
// server-side so the customs payload matches what the client used to send.
// Uses Intl (full-ICU, DST-aware) so no timezone dependency is required.
const toLocalDateTimeParts = (isoUtc) => {
  const date = new Date(isoUtc)
  if (isNaN(date.getTime())) {
    return { localDate: null, localTime: null }
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const get = (type) => {
    const part = parts.find(p => p.type === type)
    return part ? part.value : ''
  }
  // Some ICU builds render midnight as '24' with hour12:false; normalize it.
  const hour = get('hour') === '24' ? '00' : get('hour')
  return {
    localDate: `${get('year')}-${get('month')}-${get('day')}`,
    localTime: `${hour}:${get('minute')}`,
  }
}

// Swiss-German short date (DD.MM.YYYY), matching the client's dates.formatDate.
const formatDate = (localDate) => {
  if (!localDate) {
    return null
  }
  return moment(localDate, 'YYYY-MM-DD', true).locale('de-ch').format('L')
}

// Add the flight duration to the local departure time. Plain HH:mm arithmetic.
const calculateArrivalTime = (departureTime, duration) => {
  if (!departureTime) {
    return null
  }
  const { hours, minutes } = parseDuration(duration)
  return moment(departureTime, 'HH:mm').add(hours, 'hours').add(minutes, 'minutes').format('HH:mm')
}

const getDirectionDependingData = (movementType, movement, aerodrome, localTime) => {
  if (movementType === 'departure') {
    return {
      departureTime: localTime,
      arrivalCountry: aerodrome.country,
      arrivalLocation: aerodrome.name,
      arrivalTime: calculateArrivalTime(localTime, movement.duration),
    }
  }
  return {
    arrivalTime: localTime,
    departureCountry: aerodrome.country,
    departureLocation: aerodrome.name,
  }
}

const readAerodrome = async (db, icao) => {
  if (!AERODROME_CODE.test(icao)) {
    return {}
  }
  const aerodromeSnapshot = await db.ref('/aerodromes').child(icao).once('value')
  return aerodromeSnapshot.val() || {}
}

/**
 * Build the customs payload for a stored movement.
 * `mayUse(movement)` is required: whether the caller may use the stored
 * movement (owner or admin, see prepopulatedFormRoute.js). There is no
 * default, so a caller that forgets the check gets an error, not any
 * movement.
 * @returns the payload object, or null if there is no such movement the
 * caller may use (or the key is no movement key).
 */
const buildCustomsPayload = async (db, movementType, movementKey, options) => {
  const { mayUse } = options || {}
  if (typeof mayUse !== 'function') {
    throw new TypeError('buildCustomsPayload needs mayUse(movement)')
  }
  const path = Object.prototype.hasOwnProperty.call(MOVEMENT_PATHS, movementType) ? MOVEMENT_PATHS[movementType] : null
  if (!path || typeof movementKey !== 'string' || !MOVEMENT_KEY.test(movementKey)) {
    return null
  }

  const movementSnapshot = await db.ref(`/${path}`).child(movementKey).once('value')
  if (!movementSnapshot.exists()) {
    return null
  }
  const movement = movementSnapshot.val()
  if (!mayUse(movement)) {
    return null
  }

  const icao = String(movement.location || '').toUpperCase()
  const aerodrome = await readAerodrome(db, icao)

  // The home aerodrome is taken from server config, never the client. It is the
  // same identifier the customs integration is keyed by (also used as `?ad=`).
  const customsSnapshot = await db.ref('/settings/customsDeclarationApp').once('value')
  const customsSettings = customsSnapshot.val()
  const aerodromeId = customsSettings && customsSettings.aerodrome
    ? String(customsSettings.aerodrome).toLowerCase()
    : null

  const { localDate, localTime } = toLocalDateTimeParts(movement.dateTime)

  return {
    aerodromeId,
    externalId: movementKey,
    data: {
      direction: movementType,
      date: formatDate(localDate),
      phone: movement.phone,
      email: movement.email,
      registration: movement.immatriculation,
      mtow: movement.mtow,
      aircraftType: getCustomsAircraftType(movement.aircraftCategory),
      ...getDirectionDependingData(movementType, movement, aerodrome, localTime),
    },
  }
}

module.exports = {
  buildCustomsPayload,
  getCustomsAircraftType,
  parseDuration,
  calculateArrivalTime,
  formatDate,
  toLocalDateTimeParts,
}
