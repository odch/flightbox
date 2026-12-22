'use strict';

const { buildRules } = require('../../tasks/processFirebaseRules');

// The built database rules of a project config, as JSON for the emulator.
// `opts` ({env, project}) as for buildRules; a variant passes its own.
function emulatorRulesFor(config, opts = {}) {
  return JSON.stringify(buildRules(config, opts));
}

module.exports = { emulatorRulesFor };
