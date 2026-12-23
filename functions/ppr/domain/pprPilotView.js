'use strict'

const { AUTOMATIC_REVIEWER, canBeWithdrawn } = require('./pprRequest')

// What the pilot app shows of the pilot's own request. Only these fields:
// not who answered it (an admin's address), nor the hashes of the status
// links, nor the pilot's own details, which the app has already.
const FLIGHT_FIELDS = [
  'immatriculation',
  'aircraftType',
  'aircraftCategory',
  'mtow',
  'plannedDate',
  'plannedTime',
  'flightType',
  'runwayType',
  'remarks',
  'reviewRemarks',
  'createdAt'
]

function toPilotView(request) {
  const view = { key: request.key, status: request.status }
  FLIGHT_FIELDS.forEach(field => {
    if (request[field] !== undefined && request[field] !== null) {
      view[field] = request[field]
    }
  })
  view.automatic = request.reviewedBy === AUTOMATIC_REVIEWER
  view.canWithdraw = canBeWithdrawn(request)
  return view
}

module.exports = { toPilotView }
