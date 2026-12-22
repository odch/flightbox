// Builds the database rules (firebase-rules-template.json) of a project
// and env, for the gulp build (gulpfile.js buildFirebaseRules) and the
// cypress-testing deploy (.github/scripts/deploy-cypress-testing.sh).
//
// Since PR I3c no client reads or writes the Realtime Database: the web app
// and the pilot app go through the API, whose functions use the Admin SDK
// (not bound by the rules) and decide in the domain who may do what
// (functions/movements/domain). The template locks the root and holds
// nothing below it but indexes: those of the functions' queries and three
// kept from before that no query uses (aircrafts.type, aerodromes.name,
// messages.negativeTimestamp; test/rules/lockedRules.spec.js,
// functions/databaseIndexes.spec.js); the build only adds the indexes of
// the movement detections where the feature is on.

// Movement detection (projects/<name>.json `movementDetectionEnabled`): the
// node is only added when the flag is on for the env being built, so every
// other project/env renders byte-identical rules. The Cloud Functions write
// and read it with the admin SDK; clients reach the operator check through
// the app API only (functions/movementDetections), and the root locks the
// node for them like every other. Only the indexes of the functions'
// queries are added.
const MOVEMENT_DETECTION_RULES = {
  "days": { "$date": { "detections": { ".indexOn": ["source"] } } },
  "aircraftAddresses": { ".indexOn": ["at"] }
};

// Read at call time: `prodEnv` in gulpfile.js sets ENV only after this
// module is loaded.
const nodeEnv = () => process.env;

function resolveEnv(opts) {
  return opts.env || (nodeEnv().ENV === 'production' ? 'production' : 'test');
}

// `conf` is the unmerged project config (projects.load), as the gulp build
// passes it; the flag is read from the env-merged config like webpack does.
function injectMovementDetectionRules(obj, conf, env, opts = {}) {
  const project = opts.project || nodeEnv().npm_config_project || 'lszt';
  const environments = conf && conf.environments;
  if (!environments || typeof environments !== 'object' || !environments[env]
    || typeof environments[env] !== 'object') {
    return obj;
  }
  const { mergeEnvironment } = require('./generateServerConfig');
  if (mergeEnvironment(project, conf, env).movementDetectionEnabled === true) {
    obj.rules.movementDetections = JSON.parse(JSON.stringify(MOVEMENT_DETECTION_RULES));
  }
  return obj;
}

function transform(file, config, opts = {}) {
  const obj = JSON.parse(String(file.contents));
  injectMovementDetectionRules(obj, config, resolveEnv(opts), opts);
  const result = JSON.stringify(obj);
  file.contents = Buffer.from(result);
}

// The gulp plugin. gulp-through is loaded on first use only: the functions
// tests build the rules with buildRules and run where only functions/
// dependencies are installed (CI job build_functions).
let plugin = null;
function stream(...args) {
  plugin = plugin || require('gulp-through')('processFirebaseRules', transform);
  return plugin(...args);
}

// Build the rules object for a given project config, reading the template
// from disk. Exposed so the rules can be unit-tested in-memory for any
// config without running the gulp build. `opts.env` ('test'|'production')
// defaults to the build's ENV, `opts.project` to npm_config_project.
function buildRules(config, opts = {}) {
  const path = require('path');
  const fs = require('fs');
  const template = fs.readFileSync(
    path.join(__dirname, '..', 'firebase-rules-template.json'),
    'utf8'
  );
  const obj = JSON.parse(template);
  injectMovementDetectionRules(obj, config, resolveEnv(opts), opts);
  return obj;
}

module.exports = stream;
module.exports.buildRules = buildRules;
module.exports.injectMovementDetectionRules = injectMovementDetectionRules;
