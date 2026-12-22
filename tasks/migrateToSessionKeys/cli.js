'use strict';

// The command line of the migration to the e-mail keys of session mode
// (README.md):
//
//   node tasks/migrateToSessionKeys/cli.js <copy|prune>
//     --project <name> --env <environment>
//     --database-url <the environment's firebaseDatabaseUrl, exactly>
//     --users <users.json of firebase auth:export --format=json>
//     --report <file>
//     [--only-uids-not-in <the users.json of the first copy>] (copy)
//     [--write] [--accept-problems] [--allow-production]
//
// Exit codes: 0 done (or nothing to do), 1 problems not accepted (nothing
// written), or entries found written or changed by someone else while
// copying (left as they are), 2 refused before the database was opened, or because its
// instance sessions do not fit the phase (nothing written), 3 the database
// failed (or the report could not be written after the writes).
//
// The files (--users, --report, --only-uids-not-in) must be outside the
// repository: they are personal data.
//
// stdout and stderr carry counts and fixed messages only: never an
// address, an e-mail key, a uid or an error's message (it may name a
// path). The decisions per entry go only to the --report file.

const fs = require('fs');
const path = require('path');
const projects = require('../../projects');
const { mergeEnvironment, buildFirebaseAuth } = require('../generateServerConfig');
const { createRtdbMigrationStore } = require('./adapters/rtdbStore');
const {
  planMigration, parseUsersExport, withConflictsWhenWriting, phaseRefusal,
  PHASES, READ_NODES, SESSIONS, ACTIONS, PROBLEM_TYPES,
} = require('./domain/plan');

const EXIT = Object.freeze({ done: 0, problems: 1, refused: 2, failed: 3 });

const VALUE_FLAGS = Object.freeze({
  '--project': 'project',
  '--env': 'env',
  '--database-url': 'databaseUrl',
  '--users': 'users',
  '--report': 'report',
  '--only-uids-not-in': 'onlyUidsNotIn',
});
const SWITCH_FLAGS = Object.freeze({
  '--write': 'write',
  '--accept-problems': 'acceptProblems',
  '--allow-production': 'allowProduction',
});
const REQUIRED = Object.freeze(['--project', '--env', '--database-url', '--users', '--report']);
const FILE_FLAGS = Object.freeze(['--users', '--report', '--only-uids-not-in']);
const PROJECT_NAME = /^[a-z0-9-]+$/;
const REPOSITORY = path.join(__dirname, '..', '..');
const FUNCTIONS_DIR = path.join(REPOSITORY, 'functions');

const PERSONAL_DATA_NOTICE = 'This report is personal data (e-mail addresses as keys, uids): keep it on the'
  + ' operator\'s machine only and delete it, with users.json, once the migration is done.';

class Refusal extends Error {}

const refuse = (message) => {
  throw new Refusal(message);
};

// Only the class of an error, never its message (it may carry a path with
// an address)
const errorClass = error => String((error && (error.code || error.name)) || 'unknown error');

function parseArguments(argv) {
  const [phase, ...rest] = argv;
  if (!PHASES.includes(phase)) {
    refuse(`The first argument must be the phase: ${PHASES.join(' or ')}`);
  }
  const options = { phase, write: false, acceptProblems: false, allowProduction: false };
  const seen = new Set();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (seen.has(flag)) {
      refuse(`${flag} is given twice`);
    }
    seen.add(flag);
    if (Object.prototype.hasOwnProperty.call(SWITCH_FLAGS, flag)) {
      options[SWITCH_FLAGS[flag]] = true;
    } else if (Object.prototype.hasOwnProperty.call(VALUE_FLAGS, flag)) {
      const value = rest[i + 1];
      if (typeof value !== 'string' || value === '' || value.startsWith('--')) {
        refuse(`${flag} needs a value`);
      }
      options[VALUE_FLAGS[flag]] = value;
      i++;
    } else {
      refuse('Unknown argument (see tasks/migrateToSessionKeys/README.md)');
    }
  }
  REQUIRED.forEach((flag) => {
    if (options[VALUE_FLAGS[flag]] === undefined) {
      refuse(`${flag} is required`);
    }
  });
  if (options.onlyUidsNotIn !== undefined && phase !== 'copy') {
    refuse('--only-uids-not-in is for copy alone');
  }
  FILE_FLAGS.forEach((flag) => {
    const file = options[VALUE_FLAGS[flag]];
    if (file !== undefined && isInRepository(file)) {
      refuse(`${flag} names a file in the repository: keep the export and the reports outside it (personal data)`);
    }
  });
  return options;
}

// The real path of a file that may not exist yet: its directory's real
// path where that exists
function realPathOf(file) {
  const absolute = path.resolve(file);
  try {
    return fs.realpathSync(absolute);
  } catch (e) {
    try {
      return path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
    } catch (e2) {
      return absolute;
    }
  }
}

// Whether `file` is `directory` or below it. A name of the directory that
// starts with two dots ('..report.json') is below it; only '..' itself or
// a path through it ('../x') leaves it.
const within = (directory, file) => {
  const relative = path.relative(directory, file);
  return relative === ''
    || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

function isInRepository(file) {
  let repository = path.resolve(REPOSITORY);
  try {
    repository = fs.realpathSync(repository);
  } catch (e) {
    // the path as it is
  }
  return within(path.resolve(REPOSITORY), path.resolve(file)) || within(repository, realPathOf(file));
}

// The environment of the project, checked: production only when allowed,
// session mode (firebaseAuth false) only, and the database URL named must
// be the environment's, exactly
function checkTarget(options, loadProject) {
  const { project, env, databaseUrl } = options;
  if (!PROJECT_NAME.test(project)) {
    refuse('--project must be the name of a project of projects/');
  }
  let conf;
  try {
    conf = loadProject(project);
  } catch (e) {
    refuse(`Project "${project}" could not be loaded`);
  }
  const environments = conf && conf.environments;
  if (!environments || !Object.prototype.hasOwnProperty.call(environments, env)) {
    refuse(`Project "${project}" has no environment "${env}"`);
  }
  if (env === 'production' && !options.allowProduction) {
    refuse('A production environment needs --allow-production');
  }
  let merged;
  let firebaseAuth;
  try {
    merged = mergeEnvironment(project, conf, env);
    firebaseAuth = buildFirebaseAuth(project, env, merged);
  } catch (e) {
    refuse(`The configuration of ${project} ${env} is invalid (firebaseAuth must be false): ${e.message}`);
  }
  if (firebaseAuth !== false) {
    refuse(`${project} ${env} keeps Firebase Authentication: the migration needs firebaseAuth false`);
  }
  const configured = merged.firebaseDatabaseUrl;
  if (typeof configured !== 'string' || configured === '') {
    refuse(`${project} ${env} has no firebaseDatabaseUrl`);
  }
  if (databaseUrl !== configured) {
    refuse(`--database-url is not the database of ${project} ${env} (its firebaseDatabaseUrl, exactly)`);
  }
}

function readUsers(file, flag = '--users') {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    refuse(`The ${flag} file cannot be read (${errorClass(e)})`);
  }
  try {
    return parseUsersExport(text);
  } catch (e) {
    refuse(`The ${flag} file is no users export: ${e.message}`);
  }
  return null;
}

// The default store: the Admin SDK (from functions/node_modules) with the
// application-default credentials, on exactly the database named. Loaded
// only here, when the database is opened. The credentials are tried first:
// without them the SDK would retry its connection for ever. Where
// FIREBASE_DATABASE_EMULATOR_HOST names the database emulator on this
// machine, the SDK talks to it alone and gets the emulator's owner token
// instead (as the tests do); any other value of it is refused.
const LOCAL_EMULATOR = /^(127\.0\.0\.1|localhost):[0-9]{1,5}$/;

class CodedError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const fromFunctions = name => require(require.resolve(name, { paths: [FUNCTIONS_DIR] }));

// load(name) loads a module of firebase-admin; env is the environment
async function openAdminStore(databaseURL, { load = fromFunctions, env = process.env } = {}) {
  const emulatorHost = env.FIREBASE_DATABASE_EMULATOR_HOST;
  if (emulatorHost && !LOCAL_EMULATOR.test(emulatorHost)) {
    throw new CodedError('emulator-host-not-local');
  }
  const { initializeApp, applicationDefault, deleteApp } = load('firebase-admin/app');
  const { getDatabase } = load('firebase-admin/database');
  let credential;
  if (emulatorHost) {
    credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  } else {
    credential = applicationDefault();
    try {
      await credential.getAccessToken();
    } catch (e) {
      throw new CodedError('no-application-default-credentials');
    }
  }
  const app = initializeApp({ credential, databaseURL }, 'migrate-to-session-keys');
  const database = getDatabase(app);
  return { ...createRtdbMigrationStore({ db: () => database }), close: () => deleteApp(app) };
}

function printCounts(stdout, options, counts, written) {
  const afterSwitch = options.onlyUidsNotIn !== undefined ? ' after the switch (--only-uids-not-in)' : '';
  const lines = [
    `migrateToSessionKeys ${options.phase} of ${options.project} ${options.env}${afterSwitch}`
      + (options.write ? '' : ' (dry run: nothing is written)'),
    `entries: ${counts.entries}`,
    `operations: ${counts.operations}`,
    `problems: ${counts.problems}`,
    ...PROBLEM_TYPES.map(type => `  ${type}: ${counts.problemTypes[type]}`),
    'decisions per action',
    ...ACTIONS.map(action => `  ${action}: ${counts.actions[action]}`),
    `written: ${written}`,
  ];
  stdout.write(`${lines.join('\n')}\n`);
}

// The operator's report: decisions and problems name uids and e-mail keys,
// so it is written with mode 0600 (also over an existing file)
function writeReport(file, options, plan, written, now) {
  const report = {
    personalData: PERSONAL_DATA_NOTICE,
    phase: options.phase,
    project: options.project,
    env: options.env,
    databaseUrl: options.databaseUrl,
    write: options.write,
    afterSwitch: options.onlyUidsNotIn !== undefined,
    written,
    createdAt: now.toISOString(),
    counts: plan.counts,
    decisions: plan.decisions,
    problems: plan.problems,
  };
  const fd = fs.openSync(file, 'w', 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, `${JSON.stringify(report, null, 2)}\n`);
  } finally {
    fs.closeSync(fd);
  }
}

// A read that does not answer in time fails (nothing is written before
// every read has answered)
const READ_TIMEOUT_MS = 120000;

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CodedError('read-timeout')), ms);
    timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function readNodes(store, nodes) {
  const data = {};
  for (const node of nodes) {
    const value = await withTimeout(Promise.resolve(store.read(node)), READ_TIMEOUT_MS);
    data[node] = value === undefined ? null : value;
  }
  return data;
}

// The guarded write of an operation: a create (only where its entry is
// still absent) or a refresh (only where it still holds what was read).
// Answers whether it was written; operations without one answer true.
async function guardedWrite(store, operation) {
  if (operation.create) {
    return store.createIfAbsent(operation.create.path, operation.create.value);
  }
  if (operation.refresh) {
    const { path: target, expected, value } = operation.refresh;
    return store.updateIfUnchanged(target, expected, value);
  }
  return true;
}

// Applies the operations in order: an update (atomic), or a guarded write
// (create or refresh) and then its updates (the mark); a guarded write
// that finds its entry written or changed meanwhile is left as it is
// (raced). Stops at the first that fails. Answers {written, raced, error}:
// raced the source paths of the guarded writes left.
async function apply(store, operations) {
  let written = 0;
  const raced = [];
  for (const operation of operations) {
    try {
      if (!(await guardedWrite(store, operation))) {
        raced.push(operation.entry);
        continue;
      }
      await store.update(operation.updates);
    } catch (error) {
      return { written, raced, error };
    }
    written++;
  }
  return { written, raced, error: null };
}

const PHASE_REFUSALS = Object.freeze({
  switched: 'The database holds instance sessions: the switch to session mode is live. Copy again only for the'
    + ' users that were not in the first export: --only-uids-not-in <the users.json of the first copy>',
  notSwitched: '--only-uids-not-in is for a copy after the switch, and the database holds no instance session',
  notVerified: 'The database holds no personal instance session: prune only after the switch was deployed and'
    + ' verified (a central sign-in in session mode)',
});

async function migrate(options, { users, copiedBefore }, store, { stdout, stderr, now }) {
  let data;
  let sessions;
  try {
    ({ [SESSIONS]: sessions } = await readNodes(store, [SESSIONS]));
    const refusal = phaseRefusal({ phase: options.phase, sessions, afterSwitch: copiedBefore !== null });
    if (refusal !== null) {
      stderr.write(`Refused: ${PHASE_REFUSALS[refusal]}\n`);
      return EXIT.refused;
    }
    data = await readNodes(store, READ_NODES);
  } catch (e) {
    stderr.write(`Reading the database failed (${errorClass(e)}): nothing written\n`);
    return EXIT.failed;
  }
  let plan = planMigration({ phase: options.phase, users, data, copiedBefore });
  const report = written => writeReport(options.report, options, plan, written, now());

  try {
    report(0);
  } catch (e) {
    stderr.write(`The --report file cannot be written (${errorClass(e)}): nothing written\n`);
    return EXIT.refused;
  }

  if (plan.counts.problems > 0 && !options.acceptProblems) {
    printCounts(stdout, options, plan.counts, 0);
    stderr.write(`${plan.counts.problems} problem(s), left untouched and listed in the --report file:`
      + ' nothing written. Run again with --accept-problems to carry out the rest.\n');
    return EXIT.problems;
  }
  if (!options.write) {
    printCounts(stdout, options, plan.counts, 0);
    return EXIT.done;
  }

  const { written, raced, error } = await apply(store, plan.operations);
  plan = withConflictsWhenWriting(plan, raced);
  printCounts(stdout, options, plan.counts, written);
  let code = EXIT.done;
  if (raced.length > 0) {
    stderr.write(`${raced.length} e-mail-key entr${raced.length === 1 ? 'y was' : 'ies were'} written by someone`
      + ' else while copying (created or changed): left as they are, listed as conflicts in the --report file\n');
    code = EXIT.problems;
  }
  if (error) {
    stderr.write(`An update failed (${errorClass(error)}): stopped after ${written} of`
      + ` ${plan.operations.length} update(s)\n`);
    code = EXIT.failed;
  }
  try {
    report(written);
  } catch (e) {
    stderr.write(`The --report file cannot be written after the writes (${errorClass(e)})\n`);
    code = EXIT.failed;
  }
  return code;
}

/**
 * Runs the migration; resolves to the exit code. deps (all optional):
 * loadProject(name), openStore(databaseUrl) -> store (with an optional
 * close()), stdout, stderr ({write(text)}), now() -> Date; for the default
 * store (the Admin SDK) env (process.env) and loadAdmin(name) (a module of
 * firebase-admin, from functions/node_modules).
 */
async function main(argv, deps = {}) {
  const {
    loadProject = projects.load,
    env = process.env,
    loadAdmin = fromFunctions,
    stdout = process.stdout,
    stderr = process.stderr,
    now = () => new Date(),
  } = deps;
  const defaultStore = deps.openStore === undefined;
  const openStore = defaultStore ? url => openAdminStore(url, { load: loadAdmin, env }) : deps.openStore;

  let options;
  let users;
  let copiedBefore = null;
  try {
    options = parseArguments(argv);
    checkTarget(options, loadProject);
    users = readUsers(options.users);
    if (options.onlyUidsNotIn !== undefined) {
      copiedBefore = readUsers(options.onlyUidsNotIn, '--only-uids-not-in').map(user => user.localId);
    }
  } catch (e) {
    if (!(e instanceof Refusal)) {
      throw e;
    }
    stderr.write(`Refused: ${e.message}\n`);
    return EXIT.refused;
  }

  if (defaultStore && env.FIREBASE_DATABASE_EMULATOR_HOST) {
    stderr.write('Note: FIREBASE_DATABASE_EMULATOR_HOST is set: the Admin SDK uses the database emulator\n');
  }

  let store;
  try {
    store = await openStore(options.databaseUrl);
  } catch (e) {
    stderr.write(`Opening the database failed (${errorClass(e)}): nothing written\n`);
    return EXIT.failed;
  }
  try {
    return await migrate(options, { users, copiedBefore }, store, { stdout, stderr, now });
  } finally {
    if (store && typeof store.close === 'function') {
      await store.close();
    }
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }, (error) => {
    process.stderr.write(`Failed (${errorClass(error)})\n`);
    process.exitCode = EXIT.failed;
  });
}

module.exports = { main, EXIT };
