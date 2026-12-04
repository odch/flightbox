'use strict'

/**
 * Runways Port
 *
 * The runways a request lets the pilot choose from, where the aerodrome has
 * runways of more than one type (e.g. asphalt and grass).
 * Implementations: deployConfigRunways (current).
 *
 * @typedef {Object} Runways
 * @property {function(): {choices: Array<{type: string, runways: string[]}>, noRunwayIfHelicopter: boolean}} getRunwayChoice
 *   One choice per runway type with the names of its runways, none where
 *   the runways have one type; and whether helicopters choose none.
 */

module.exports = {}
