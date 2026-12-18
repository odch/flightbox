'use strict';

// CLI of the movement detection job (spec §4.6). Exit codes: 0 ok, disabled
// or dry run; 1 error; 2 usage; 3 ADS-B archive not published yet.

const fs = require('fs');
const path = require('path');
const { loadJobConfig, listJobTargets } = require('./config');
const { parseDateArg, UsageError } = require('./dates');
const { runAdsb, runAdsbTargets } = require('./adsb');
const { fetchLogbook, ognToDetections } = require('./ogn');
const { buildPayload } = require('./payload');
const { putDetections } = require('./post');

const DATE_USAGE = '[--date YYYY-MM-DD | YYYY-MM-DD..YYYY-MM-DD | YYYY-MM-DD,YYYY-MM-DD,...]';
const USAGE = 'Usage:\n'
  + `  node tasks/movementDetection/run.js --project <name> --env <test|production> --source <adsb|ogn> ${DATE_USAGE}`
  + ' [--expect-firebase-project <id>] [--dry-run] [--out <file> | --in <file>]\n'
  + `  node tasks/movementDetection/run.js --all --source adsb ${DATE_USAGE} [--out-dir <dir>] [--dry-run]\n`
  + '--all downloads the ADS-B archive once and writes the payload of each enabled'
  + ' project/env to <dir>/<project>_<env>.json; --in uploads such a file.\n'
  + 'Without --date: ADS-B the previous UTC day, OGN yesterday and today (Zurich).';

const FLAG_OPTIONS = {
  '--dry-run': 'dryRun',
  '--all': 'all',
};

const VALUE_OPTIONS = {
  '--project': 'project',
  '--env': 'env',
  '--source': 'source',
  '--date': 'date',
  '--expect-firebase-project': 'expectFirebaseProject',
  '--out': 'out',
  '--out-dir': 'outDir',
  '--in': 'in',
};

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function parseArgs(argv) {
  const args = { dryRun: false, all: false };
  for (let k = 0; k < argv.length; k += 1) {
    const arg = argv[k];
    if (FLAG_OPTIONS[arg]) {
      args[FLAG_OPTIONS[arg]] = true;
      continue;
    }
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const key = VALUE_OPTIONS[flag];
    if (!key) {
      throw new UsageError(`unknown argument: ${arg}`);
    }
    let value;
    if (eq !== -1) {
      value = arg.slice(eq + 1);
    } else {
      k += 1;
      value = argv[k];
    }
    if (value === undefined || value === '' || (eq === -1 && value.startsWith('--'))) {
      throw new UsageError(`missing value for ${flag}`);
    }
    if (args[key] !== undefined) {
      throw new UsageError(`duplicate argument: ${flag}`);
    }
    args[key] = value;
  }
  if (!['adsb', 'ogn'].includes(args.source)) {
    throw new UsageError('--source must be adsb or ogn');
  }
  if (args.all) {
    ['project', 'env', 'expectFirebaseProject', 'out', 'in'].forEach(key => {
      if (args[key] !== undefined) {
        const flag = Object.keys(VALUE_OPTIONS).find(name => VALUE_OPTIONS[name] === key);
        throw new UsageError(`${flag} cannot be used with --all`);
      }
    });
    if (args.source !== 'adsb') {
      throw new UsageError('--all needs --source adsb');
    }
    if (args.outDir === undefined && !args.dryRun) {
      throw new UsageError('--all needs --out-dir or --dry-run');
    }
    return args;
  }
  if (args.outDir !== undefined) {
    throw new UsageError('--out-dir needs --all');
  }
  if (!args.project) {
    throw new UsageError('--project is required');
  }
  if (!['test', 'production'].includes(args.env)) {
    throw new UsageError('--env must be test or production');
  }
  if (args.in !== undefined && args.date !== undefined) {
    throw new UsageError('--in cannot be used with --date (the file holds the days)');
  }
  if (args.in !== undefined && args.out !== undefined) {
    throw new UsageError('--in cannot be used with --out');
  }
  return args;
}

const countBy = list => list.reduce((acc, det) => {
  acc[det.kind] = (acc[det.kind] || 0) + 1;
  return acc;
}, {});

const localTimeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

// Dry run only (never in the scheduled job): one line per detection.
function describeDetection(det) {
  const parts = [
    localTimeFormat.format(new Date(det.time * 1000)),
    det.kind.padEnd(12),
    (det.registration || `${det.addressType} ${det.address}`).padEnd(12),
    (det.aircraftType || '').padEnd(6),
  ];
  if (det.runway) {
    parts.push(`rwy ${det.runway} (${det.headingDeg})`);
  }
  if (det.bearingDeg !== undefined) {
    parts.push(`sector ${det.sector || '-'} (${det.bearingDeg})`);
  }
  if (det.minAglFt !== undefined) {
    parts.push(`min ${det.minAglFt} ft AGL`);
  }
  if (det.towed) {
    parts.push('towed');
  }
  if (det.towing) {
    parts.push('towing');
  }
  if (det.category && det.category !== 'unknown') {
    parts.push(det.category);
  }
  return parts.join('  ');
}

async function detectDay({ source, date, cfg, fetch, now, log, sleep, env }) {
  if (source === 'adsb') {
    return runAdsb({ date, cfg: cfg.detection, fetch, token: env.GITHUB_TOKEN, log, sleep });
  }
  const logbook = await fetchLogbook({ code: cfg.detection.ogn.airfieldCode, date, fetch });
  const result = ognToDetections(logbook, { date, cfg: cfg.detection, now: now() });
  log(`ogn ${date}: ${result.coverage.flights} flights, ${result.coverage.devicesDropped} devices dropped, `
    + `detections ${JSON.stringify(countBy(result.detections))}`);
  return result;
}

const describePayload = payload => `${payload.detections.length} detections`
  + ` ${JSON.stringify(countBy(payload.detections))}, coverage ${JSON.stringify(payload.coverage)}`;

function logPayload(log, payload, label = '') {
  log(`dry run ${payload.source} ${payload.date}${label}: ${describePayload(payload)}`);
  payload.detections.forEach(det => log(`  ${describeDetection(det)}`));
}

const payloadFile = (dir, key) => path.join(dir, `${key}.json`);

function writePayloads(file, payloads) {
  const content = payloads.length === 1 ? payloads[0] : payloads;
  fs.writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`);
}

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// The payloads of an --out or --out-dir file; throws unless each one is of
// `source` and aerodrome `icao`.
function readPayloads(file, { source, icao }) {
  let content;
  try {
    content = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read ${file}: ${error.message}`);
  }
  const payloads = Array.isArray(content) ? content : [content];
  if (payloads.length === 0) {
    throw new Error(`${file} holds no payload`);
  }
  payloads.forEach(payload => {
    if (!isPlainObject(payload) || typeof payload.date !== 'string' || !Array.isArray(payload.detections)) {
      throw new Error(`${file} does not hold detection payloads`);
    }
    if (payload.source !== source || payload.aerodrome !== icao) {
      throw new Error(`${file} holds ${payload.source} detections of ${payload.aerodrome}, `
        + `not ${source} detections of ${icao}`);
    }
  });
  return payloads;
}

function parseDates(args, { source, now, maxAgeH, log }) {
  try {
    return parseDateArg(args.date, { source, now: now(), maxAgeH });
  } catch (error) {
    if (error instanceof UsageError) {
      log(error.message);
      return null;
    }
    throw error;
  }
}

// --all: one ADS-B download for every enabled project/env.
async function mainAll(args, { fetch, now, log, sleep, env, listTargets }) {
  let targets;
  try {
    targets = listTargets('adsb');
  } catch (error) {
    log(error.message);
    return 1;
  }
  if (targets.length === 0) {
    log('no project/env has ADS-B movement detection enabled');
    return 0;
  }
  log(`adsb targets: ${targets.map(target => target.key).join(', ')}`);
  const dates = parseDates(args, { source: 'adsb', now, log });
  if (!dates) {
    return 2;
  }
  const payloads = new Map(targets.map(target => [target.key, []]));
  for (const date of dates) {
    let results;
    try {
      results = await runAdsbTargets({
        date,
        targets: targets.map(target => ({ key: target.key, cfg: target.cfg.detection })),
        fetch,
        token: env.GITHUB_TOKEN,
        log,
        sleep,
      });
    } catch (error) {
      if (error.code === 'NOT_PUBLISHED') {
        log(error.message);
        return 3;
      }
      log(`adsb ${date}: ${error.message}`);
      return 1;
    }
    targets.forEach(target => {
      const result = results.get(target.key);
      const payload = buildPayload({
        icao: target.cfg.icao, date, source: 'adsb', coverage: result.coverage, detections: result.detections,
      });
      payloads.get(target.key).push(payload);
      if (args.dryRun) {
        logPayload(log, payload, ` ${target.key}`);
      }
    });
  }
  if (args.outDir !== undefined) {
    try {
      fs.mkdirSync(args.outDir, { recursive: true });
      targets.forEach(target => writePayloads(payloadFile(args.outDir, target.key), payloads.get(target.key)));
    } catch (error) {
      log(`cannot write to ${args.outDir}: ${error.message}`);
      return 1;
    }
    log(`payloads written to ${args.outDir}`);
  }
  return 0;
}

async function main(argv, {
  fetch = globalThis.fetch,
  now = Date.now,
  log = console.log,
  sleep = defaultSleep,
  env = process.env,
  loadConfig = loadJobConfig,
  listTargets = listJobTargets,
} = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    log(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (args.all) {
    return mainAll(args, { fetch, now, log, sleep, env, listTargets });
  }
  const { project, source } = args;

  let cfg;
  try {
    cfg = loadConfig({ project, env: args.env, expectFirebaseProject: args.expectFirebaseProject });
  } catch (error) {
    log(error.message);
    return 1;
  }
  if (cfg.enabled !== true) {
    log(`movement detection disabled for ${project}/${args.env}`);
    return 0;
  }
  if (!cfg.detection || typeof cfg.detection !== 'object') {
    log(`movement detection config missing for ${project}/${args.env}`);
    return 1;
  }
  if (!cfg.detection[source] || cfg.detection[source].enabled !== true) {
    log(`source disabled: ${source}`);
    return 0;
  }

  let stored = null;
  let dates;
  if (args.in !== undefined) {
    try {
      stored = readPayloads(args.in, { source, icao: cfg.icao });
    } catch (error) {
      log(error.message);
      return 1;
    }
    dates = stored.map(payload => payload.date);
  } else {
    dates = parseDates(args, {
      source, now, maxAgeH: source === 'ogn' ? cfg.detection.ogn.maxAgeH : undefined, log,
    });
    if (!dates) {
      return 2;
    }
  }

  // --dry-run and --out never upload; otherwise the service token is
  // required.
  const upload = !args.dryRun && args.out === undefined;
  const token = env.MOVEMENT_DETECTION_TOKEN;
  if (upload && !token) {
    log('MOVEMENT_DETECTION_TOKEN is not set (use --dry-run to run without uploading)');
    return 2;
  }
  const baseUrl = env.FLIGHTBOX_API_URL
    || `https://europe-west1-${cfg.firebaseProjectId}.cloudfunctions.net/api`;

  const payloads = [];
  for (const [index, date] of dates.entries()) {
    let payload;
    if (stored) {
      payload = stored[index];
    } else {
      let result;
      try {
        result = await detectDay({ source, date, cfg, fetch, now, log, sleep, env });
      } catch (error) {
        if (error.code === 'NOT_PUBLISHED') {
          log(error.message);
          return 3;
        }
        log(`${source} ${date}: ${error.message}`);
        return 1;
      }
      payload = buildPayload({
        icao: cfg.icao,
        date,
        source,
        coverage: result.coverage,
        detections: result.detections,
      });
    }
    payloads.push(payload);
    if (args.dryRun) {
      logPayload(log, payload);
    }
    if (upload) {
      try {
        await putDetections({ baseUrl, token, payload, fetch, sleep, log });
      } catch (error) {
        log(error.message);
        return 1;
      }
    }
  }

  if (args.out !== undefined) {
    try {
      writePayloads(args.out, payloads);
    } catch (error) {
      log(`cannot write ${args.out}: ${error.message}`);
      return 1;
    }
    log(`payload written to ${args.out}`);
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

module.exports = { main, parseArgs, readPayloads, payloadFile, USAGE };
