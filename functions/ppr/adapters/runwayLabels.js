'use strict'

// The runway types (aerodrome.runways[].type) in the PPR emails, in both
// languages. Ports ppr.runwayTypes from src/locales/de.json and en.json
// (functions are deployed without the client sources); parity with the
// client is enforced by runwayLabels.spec.js.
const RUNWAY_TYPE_LABELS = Object.freeze({
  de: Object.freeze({ A: 'Hartbelag', G: 'Gras' }),
  en: Object.freeze({ A: 'Paved', G: 'Grass' })
})

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

/**
 * The label of a runway type, e.g. 'Gras', or the type as it is when it has
 * none (runwaySurface in src/modules/ppr/runways.ts).
 *
 * @param {string} runwayType
 * @param {boolean} [english]
 * @returns {string}
 */
function runwaySurface(runwayType, english) {
  const labels = RUNWAY_TYPE_LABELS[english ? 'en' : 'de']
  return hasOwn(labels, runwayType) ? labels[runwayType] : runwayType
}

/**
 * The runway a request names, as the app shows it (src/modules/ppr/runways.ts):
 * the label of its type with the names of its runways, e.g. 'Gras (05R/23L)'.
 * An unknown type is shown as it is, and without runways when no choice has
 * it (e.g. the aerodrome's runways changed since).
 *
 * @param {string} runwayType
 * @param {Array<{type: string, runways: string[]}>} [choices] - pprRunwayChoice().choices
 * @param {boolean} [english]
 * @returns {string}
 */
function runwayLabel(runwayType, choices, english) {
  const surface = runwaySurface(runwayType, english)
  const choice = Array.isArray(choices) ? choices.find(candidate => candidate.type === runwayType) : undefined
  return choice ? `${surface} (${choice.runways.join('/')})` : surface
}

module.exports = {
  RUNWAY_TYPE_LABELS,
  runwaySurface,
  runwayLabel
}
