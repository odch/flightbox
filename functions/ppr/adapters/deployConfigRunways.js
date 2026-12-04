'use strict'

const { pprRunwayChoice } = require('../deployConfig')

// From the deploy config (tasks/generatePprConfig.js), which is built from
// the same project config as the request form
function getRunwayChoice() {
  return pprRunwayChoice()
}

module.exports = { getRunwayChoice }
