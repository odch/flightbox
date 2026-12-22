'use strict';

// Plan step of the movement detection workflow. GitHub starts scheduled
// runs late (hours, not minutes) or not at all, so a run does not stand
// for a day: each run works out what is due when it starts.
// - ADS-B: of the last CANDIDATE_DAYS UTC days, those whose archive is
//   published and that no earlier run uploaded to every target (an
//   artifact named doneMarkerName(date) marks that).
// - OGN: nothing to plan; each run fetches yesterday and today (run.js).
// It also lists the targets (project/env) of each source from the config,
// which become the matrix of the upload jobs.
//
// Writes the outputs adsb_dates, adsb_targets and ogn_targets (JSON) to the
// file $GITHUB_OUTPUT, or logs them without it. Exit codes: 0 ok, 1 error,
// 2 usage.

const fs = require('fs');
const { listJobTargets } = require('./config');
const { listArchiveParts } = require('./adsb');
const { addDays, parseDateArg, UsageError } = require('./dates');

const SOURCES = ['adsb', 'ogn'];
const CANDIDATE_DAYS = 3;
const USAGE = 'Usage: node tasks/movementDetection/plan.js --sources <adsb,ogn | adsb | ogn>'
  + ' [--date YYYY-MM-DD | YYYY-MM-DD..YYYY-MM-DD]\n'
  + 'With --date, the ADS-B days are the given ones, done or not.';

const doneMarkerName = date => `movement-detection-adsb-done-${date}`;

// The secret of the environment movement-detection with the target's
// service token, e.g. MOVEMENT_DETECTION_TOKEN_LSZE_PROD.
const tokenSecretName = (project, env) => `MOVEMENT_DETECTION_TOKEN_${project.toUpperCase()}_`
  + (env === 'production' ? 'PROD' : 'TEST');

function parseArgs(argv) {
  const args = {};
  for (let k = 0; k < argv.length; k += 1) {
    const arg = argv[k];
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const key = { '--sources': 'sources', '--date': 'date' }[flag];
    if (!key) {
      throw new UsageError(`unknown argument: ${arg}`);
    }
    const value = eq === -1 ? argv[(k += 1)] : arg.slice(eq + 1);
    if (value === undefined || value === '' || (eq === -1 && value.startsWith('--'))) {
      throw new UsageError(`missing value for ${flag}`);
    }
    if (args[key] !== undefined) {
      throw new UsageError(`duplicate argument: ${flag}`);
    }
    args[key] = value;
  }
  if (args.sources === undefined) {
    throw new UsageError('--sources is required');
  }
  const sources = args.sources.split(',');
  if (sources.some(source => !SOURCES.includes(source)) || new Set(sources).size !== sources.length) {
    throw new UsageError('--sources must be adsb, ogn or adsb,ogn');
  }
  return { sources, date: args.date };
}

const matrixEntry = ({ key, project, env }) => ({ key, project, env, secret: tokenSecretName(project, env) });

// Whether a run that did not expire yet left the done marker of `date`.
async function isDone(date, { fetch, token, repository }) {
  const url = `https://api.github.com/repos/${repository}/actions/artifacts`
    + `?name=${encodeURIComponent(doneMarkerName(date))}&per_page=100`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'flightbox-movement-detection',
    },
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`artifacts of ${repository}: HTTP ${res.status}`);
  }
  const body = await res.json();
  return (Array.isArray(body.artifacts) ? body.artifacts : []).some(artifact => artifact && artifact.expired === false);
}

async function dueAdsbDates({ now, fetch, env, log }) {
  const token = env.GITHUB_TOKEN;
  const repository = env.GITHUB_REPOSITORY;
  if (!token || !repository) {
    throw new UsageError('GITHUB_TOKEN and GITHUB_REPOSITORY are needed to find the done days (or pass --date)');
  }
  const yesterday = new Date(now - 24 * 3600 * 1000).toISOString().slice(0, 10);
  const due = [];
  for (let back = CANDIDATE_DAYS - 1; back >= 0; back -= 1) {
    const date = addDays(yesterday, -back);
    if (await isDone(date, { fetch, token, repository })) {
      log(`adsb ${date}: done`);
      continue;
    }
    try {
      await listArchiveParts({ utcDay: date, fetch, token });
    } catch (error) {
      if (error.code === 'NOT_PUBLISHED') {
        log(`adsb ${date}: ${error.message}`);
        continue;
      }
      throw error;
    }
    log(`adsb ${date}: due`);
    due.push(date);
  }
  return due;
}

function writeOutputs(outputs, { env, log }) {
  const lines = Object.entries(outputs).map(([name, value]) => `${name}=${JSON.stringify(value)}`);
  lines.forEach(line => log(line));
  if (env.GITHUB_OUTPUT) {
    fs.appendFileSync(env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  }
}

async function main(argv, {
  fetch = globalThis.fetch,
  now = Date.now,
  log = console.log,
  env = process.env,
  listTargets = listJobTargets,
} = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    log(`${error.message}\n${USAGE}`);
    return 2;
  }
  const outputs = { adsb_dates: [], adsb_targets: [], ogn_targets: [] };
  try {
    if (args.sources.includes('ogn')) {
      outputs.ogn_targets = listTargets('ogn').map(matrixEntry);
    }
    if (args.sources.includes('adsb')) {
      outputs.adsb_targets = listTargets('adsb').map(matrixEntry);
      if (outputs.adsb_targets.length > 0) {
        outputs.adsb_dates = args.date === undefined
          ? await dueAdsbDates({ now: now(), fetch, env, log })
          : parseDateArg(args.date, { source: 'adsb', now: now() });
      }
    }
  } catch (error) {
    log(error.message);
    return error instanceof UsageError ? 2 : 1;
  }
  try {
    writeOutputs(outputs, { env, log });
  } catch (error) {
    log(`cannot write the outputs: ${error.message}`);
    return 1;
  }
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    code => {
      process.exitCode = code;
    },
    error => {
      console.error(error);
      process.exitCode = 1;
    }
  );
}

module.exports = { main, parseArgs, doneMarkerName, tokenSecretName, CANDIDATE_DAYS };
