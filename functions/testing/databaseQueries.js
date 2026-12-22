'use strict';

// Test helper (specs and test/rules only, never required by deployed code):
// every ordered query the deployed functions code sends to the Realtime
// Database, with the node it runs on and the child it orders by. Since PR
// I3c the database rules hold nothing below the root but indexes
// (firebase-rules-template.json): those these queries need, and three kept
// from before that no query uses (aircrafts.type, aerodromes.name,
// messages.negativeTimestamp; test/rules/lockedRules.spec.js). Without the
// .indexOn the server sends the whole node and the Admin SDK filters it
// ("Using an unspecified index").
//
// A static scan of functions/ without the specs, the testing/ helpers and
// node_modules: every .orderByChild(...) and .orderByValue() (orderByKey
// needs no index). A query written as `.ref('<path>').orderByChild('<child>')`
// is resolved from the text; every other one, whose node or child the code
// builds at run time, must be listed in DYNAMIC_QUERIES, and each entry
// there must still match a query of the code. Only Node's own modules: the
// root jest run (test:app) and the functions jest run both load it.

const fs = require('fs');
const path = require('path');

const FUNCTIONS = path.join(__dirname, '..');

// The queries whose node (or child) the code builds at run time: the file
// (relative to functions/), the argument of orderByChild as written, the
// nodes it runs on ('$name' for a key the code fills in) and, for an
// argument that is not a literal, the children it can take.
const MOVEMENT_NODES = Object.freeze(['departures', 'arrivals']);

const DYNAMIC_QUERIES = Object.freeze([
  // const PATH = '/status'
  { file: 'aerodromeStatus/adapters/rtdbStatusStore.js', arg: "'timestamp'", paths: ['status'] },
  // loadByImmatriculation('/departures' | '/arrivals', ...)
  { file: 'associatedMovements/utils.js', arg: "'immatriculation'", paths: MOVEMENT_NODES },
  // const ref = db.ref('/webauthnChallenges')
  { file: 'auth/cleanupExpiredWebauthnChallenges.js', arg: "'expiry'", paths: ['webauthnChallenges'] },
  // const codesRef = db.ref('/signInCodes')
  { file: 'auth/generateSignInCode.js', arg: "'email'", paths: ['signInCodes'] },
  { file: 'auth/verifySignInCode.js', arg: "'email'", paths: ['signInCodes'] },
  // const PATH = 'centralSignInTokens'
  { file: 'centralSignIn/adapters/usedSignInTokens.js', arg: "'expiry'", paths: ['centralSignInTokens'] },
  // pathOf(type): '/departures' | '/arrivals'
  { file: 'movementDetections/adapters/rtdbDetectionMovementStore.js', arg: "'immatriculation'", paths: MOVEMENT_NODES },
  { file: 'movementDetections/adapters/rtdbDetectionMovementStore.js', arg: "'dateTime'", paths: MOVEMENT_NODES },
  // `${root}/days/${date}/detections` and `${root}/aircraftAddresses`,
  // root = '/movementDetections'
  { file: 'movementDetections/cleanup.js', arg: "'source'", paths: ['movementDetections/days/$date/detections'] },
  { file: 'movementDetections/cleanup.js', arg: "'at'", paths: ['movementDetections/aircraftAddresses'] },
  // `/${type}s`, type 'departure' | 'arrival'
  { file: 'movementDetections/recompute.js', arg: "'dateTime'", paths: MOVEMENT_NODES },
  // pathOf(type); orderBy: 'negativeTimestamp' (all) or
  // 'createdBy_orderKey' (own movements)
  {
    file: 'movements/adapters/rtdbMovementList.js',
    arg: 'orderBy',
    paths: MOVEMENT_NODES,
    children: ['negativeTimestamp', 'createdBy_orderKey'],
  },
  // pathOf(type)
  { file: 'movements/adapters/rtdbMovementRepository.js', arg: "'createdBy_orderKey'", paths: MOVEMENT_NODES },
  { file: 'movements/adapters/rtdbMovementRepository.js', arg: "'negativeTimestamp'", paths: MOVEMENT_NODES },
  { file: 'movements/adapters/rtdbMovementRepository.js', arg: "'dateTime'", paths: MOVEMENT_NODES },
  // pprRef(): db.ref('/pprRequests')
  { file: 'ppr/adapters/firebasePprRepository.js', arg: "'negativeTimestamp'", paths: ['pprRequests'] },
  { file: 'ppr/adapters/firebasePprRepository.js', arg: "'createdBy'", paths: ['pprRequests'] },
  // const PATH = 'sessions' (revoking by kind, the cleanup by expiry)
  { file: 'sessions/adapters/rtdbSessionStore.js', arg: "'kind'", paths: ['sessions'] },
  { file: 'sessions/adapters/rtdbSessionStore.js', arg: "'expiresAt'", paths: ['sessions'] },
  // NODES[type]: '/departures' | '/arrivals'
  { file: 'reports/adapters/rtdbReportMovementStore.js', arg: "'dateTime'", paths: MOVEMENT_NODES },
  // `/${list}`, list 'departures' | 'arrivals'
  { file: 'reports/airstat/loadAirstatData.js', arg: "'dateTime'", paths: MOVEMENT_NODES },
]);

// The deployed sources: no specs, no testing/ helpers, no node_modules.
function deployedSources(dir = FUNCTIONS) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name === 'testing' || entry.name.startsWith('.')
        ? []
        : deployedSources(full);
    }
    return entry.name.endsWith('.js') && !entry.name.endsWith('.spec.js') ? [full] : [];
  });
}

// The source without its comments, line breaks kept (for the line numbers).
// A // after a colon or a quote is taken for part of a string (a URL).
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
}

const QUERY = /\.orderBy(Child|Value)\s*\(([^)]*)\)/g;
const LITERAL = /^(['"])([^'"]+)\1$/;
// `.ref('<path>')` right before the query (whitespace and line breaks
// between them allowed)
const LITERAL_REF = /\.ref\(\s*(['"])\/?([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)\1\s*\)\s*$/;

const lineOf = (source, index) => source.slice(0, index).split('\n').length;

/**
 * Every orderByChild/orderByValue of the deployed functions code:
 * [{file, line, arg, child (null when not a literal), path (null when not
 * resolved from the text)}]. orderByValue counts as child '.value'.
 */
function scanQueries(files = deployedSources()) {
  return files.flatMap(file => {
    const source = stripComments(fs.readFileSync(file, 'utf8'));
    return [...source.matchAll(QUERY)].map(match => {
      const arg = match[2].trim();
      const literal = arg.match(LITERAL);
      const ref = source.slice(0, match.index).match(LITERAL_REF);
      const child = match[1] === 'Value' ? '.value' : (literal ? literal[2] : null);
      return {
        file: path.relative(FUNCTIONS, file).split(path.sep).join('/'),
        line: lineOf(source, match.index),
        arg: match[1] === 'Value' ? '' : arg,
        child,
        path: ref ? ref[2] : null,
      };
    });
  });
}

const entryFor = query => DYNAMIC_QUERIES.find(entry => entry.file === query.file && entry.arg === query.arg);

/**
 * The (node, child) pairs the deployed code queries: [{file, line, path,
 * child}], one per node and child. Also returns the queries it could not
 * resolve (neither from the text nor from DYNAMIC_QUERIES) and the entries
 * of DYNAMIC_QUERIES no query matched.
 */
function serverQueries(scanned = scanQueries()) {
  const queries = [];
  const unresolved = [];
  const used = new Set();
  scanned.forEach(query => {
    const entry = query.path === null || query.child === null ? entryFor(query) : null;
    if (query.path !== null && query.child !== null) {
      queries.push({ file: query.file, line: query.line, path: query.path, child: query.child });
      return;
    }
    if (!entry) {
      unresolved.push(query);
      return;
    }
    used.add(entry);
    const children = query.child !== null ? [query.child] : (entry.children || []);
    if (children.length === 0) {
      unresolved.push(query);
      return;
    }
    entry.paths.forEach(nodePath => children.forEach(child => {
      queries.push({ file: query.file, line: query.line, path: nodePath, child });
    }));
  });
  const unused = DYNAMIC_QUERIES.filter(entry => !used.has(entry));
  return { queries, unresolved, unused };
}

/**
 * The .indexOn of a node in built rules ({rules: ...}), as an array; a
 * '$name' segment of `nodePath` matches the wildcard key of its level.
 * [] when the node or its index is not there.
 */
function indexOnOf(rules, nodePath) {
  let node = rules && rules.rules;
  for (const segment of nodePath.split('/')) {
    if (node === null || typeof node !== 'object') {
      return [];
    }
    if (segment.startsWith('$')) {
      const wildcard = Object.keys(node).find(key => key.startsWith('$'));
      node = wildcard === undefined ? undefined : node[wildcard];
    } else {
      node = node[segment];
    }
  }
  if (node === null || typeof node !== 'object' || node['.indexOn'] === undefined) {
    return [];
  }
  const index = node['.indexOn'];
  return Array.isArray(index) ? index : [index];
}

module.exports = {
  DYNAMIC_QUERIES, stripComments, scanQueries, serverQueries, indexOnOf,
};
