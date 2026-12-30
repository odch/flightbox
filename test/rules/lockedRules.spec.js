/**
 * @jest-environment node
 */
'use strict';

const fs = require('fs');
const path = require('path');
const projects = require('../../projects');
const processFirebaseRules = require('../../tasks/processFirebaseRules');

const { buildRules } = processFirebaseRules;
const { mergeEnvironment } = require('../../tasks/generateServerConfig');

// Since PR I3c no client reads or writes the Realtime Database: the web
// app and the pilot app go through the API, whose functions use the Admin
// SDK (not bound by the rules) and decide in the domain who may do what.
// So the database rules lock the whole database at the root and hold
// nothing below it but indexes: those of the functions' queries
// (functions/databaseIndexes.spec.js checks each query has its index) and
// three kept from before (INDEXES).
// Pinned for the template and for the rules of every project and env as
// the deploy builds them (gulpfile.js: projects.load with ENV and
// npm_config_project; deploy-cypress-testing.sh: buildRules with env and
// project), movementDetectionEnabled ones included.

const ROOT = path.join(__dirname, '..', '..');
const TEMPLATE = path.join(ROOT, 'firebase-rules-template.json');

const PROJECT_NAMES = fs.readdirSync(path.join(ROOT, 'projects'))
  .filter(file => file.endsWith('.json') && file !== 'default.json')
  .map(file => file.replace(/\.json$/, ''))
  .sort();

const TARGETS = PROJECT_NAMES.flatMap(project =>
  Object.keys(projects.load(project).environments).map(env => [project, env]));

const detectionEnabled = (project, env) =>
  mergeEnvironment(project, projects.load(project), env).movementDetectionEnabled === true;

// Every index the rules keep, by node (order does not matter): those of
// the functions' queries, plus those of /aircrafts, /aerodromes and
// /messages, kept as they were.
const INDEXES = Object.freeze({
  departures: ['createdBy_orderKey', 'dateTime', 'immatriculation', 'negativeTimestamp'],
  arrivals: ['createdBy_orderKey', 'dateTime', 'immatriculation', 'negativeTimestamp'],
  aircrafts: ['type'],
  aerodromes: ['name'],
  messages: ['negativeTimestamp'],
  status: ['timestamp'],
  'card-payments': ['timestamp'],
  signInCodes: ['email'],
  centralSignInTokens: ['expiry'],
  webauthnChallenges: ['expiry'],
  pprRequests: ['createdBy', 'negativeTimestamp'],
  // the instance sessions (functions/sessions, PR FA2): revoking the
  // guest or kiosk sessions by kind, the cleanup by expiry
  sessions: ['expiresAt', 'kind'],
});

// Where movementDetectionEnabled is on, also these
const DETECTION_INDEXES = Object.freeze({
  'movementDetections/days/$date/detections': ['source'],
  'movementDetections/aircraftAddresses': ['at'],
});

// A key of the database: no . # $ [ ] / (a wildcard starts with $)
const PATH_SEGMENT = /^\$?[^.#$[\]/]+$/;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * What keeps built rules ({rules: ...}) from the locked shape: the root
 * .read and .write false; below the root only path segments and .indexOn
 * (no .read, .write or .validate at any depth), every .indexOn a list of
 * child names, no branch without an index.
 */
function shapeProblems(rules) {
  const problems = [];
  if (!isObject(rules) || Object.keys(rules).join() !== 'rules' || !isObject(rules.rules)) {
    return ['the file is not {"rules": {...}}'];
  }
  const root = rules.rules;
  if (root['.read'] !== false) {
    problems.push(`/ .read is ${JSON.stringify(root['.read'])}, not false`);
  }
  if (root['.write'] !== false) {
    problems.push(`/ .write is ${JSON.stringify(root['.write'])}, not false`);
  }

  // Returns whether the branch holds an index
  const visit = (node, at) => {
    let indexed = false;
    Object.entries(node).forEach(([key, value]) => {
      const where = `${at}/${key}`;
      if (key === '.indexOn') {
        const valid = Array.isArray(value) && value.length > 0
          && value.every(child => typeof child === 'string' && child !== '');
        if (!valid) {
          problems.push(`${where} is ${JSON.stringify(value)}, not a list of children`);
        }
        indexed = true;
      } else if (key.startsWith('.')) {
        problems.push(`${where} below the root`);
      } else if (!PATH_SEGMENT.test(key)) {
        problems.push(`${where}: not a path segment`);
      } else if (!isObject(value)) {
        problems.push(`${where} is ${JSON.stringify(value)}, not a node`);
      } else if (visit(value, where)) {
        indexed = true;
      } else {
        problems.push(`${where} holds no index`);
      }
    });
    return indexed;
  };

  Object.entries(root).forEach(([key, value]) => {
    if (key === '.read' || key === '.write') {
      return;
    }
    if (key.startsWith('.')) {
      problems.push(`/${key} at the root`);
    } else if (!PATH_SEGMENT.test(key)) {
      problems.push(`/${key}: not a path segment`);
    } else if (!isObject(value)) {
      problems.push(`/${key} is ${JSON.stringify(value)}, not a node`);
    } else if (!visit(value, `/${key}`)) {
      problems.push(`/${key} holds no index`);
    }
  });
  return problems;
}

/** {'<node path>': [children, sorted]} of every .indexOn ('$...' for wildcards). */
function indexesOf(rules) {
  const found = {};
  const visit = (node, at) => Object.entries(node).forEach(([key, value]) => {
    if (key === '.indexOn') {
      found[at.join('/')] = [].concat(value).sort();
    } else if (isObject(value)) {
      visit(value, [...at, key]);
    }
  });
  visit(rules.rules, []);
  return found;
}

const expectedIndexes = withDetections => ({
  ...INDEXES,
  ...(withDetections ? DETECTION_INDEXES : {}),
});

const sorted = table => Object.fromEntries(Object.keys(table).sort()
  .map(key => [key, [...table[key]].sort()]));

// The rules as gulpfile.js buildFirebaseRules writes them: the template
// through the gulp stream of processFirebaseRules (projects.load, the env
// from ENV and the project from npm_config_project, read while the stream
// runs), then parsed as its prettyPrintJson step parses them.
async function gulpRules(project, env) {
  const saved = { ENV: process.env.ENV, npm_config_project: process.env.npm_config_project };
  process.env.npm_config_project = project;
  if (env === 'production') {
    process.env.ENV = 'production';
  } else {
    delete process.env.ENV;
  }
  try {
    return await new Promise((resolve, reject) => {
      const stream = processFirebaseRules(projects.load(project));
      stream.on('data', file => {
        try {
          resolve(JSON.parse(String(file.contents)));
        } catch (error) {
          reject(error);
        }
      });
      stream.on('error', reject);
      // What the plugin reads of gulp.src's Vinyl file (vinyl is no direct
      // dependency of the root package; harnessDependencies.spec.js).
      stream.write({ path: TEMPLATE, contents: fs.readFileSync(TEMPLATE), isNull: () => false });
      stream.end();
    });
  } finally {
    Object.entries(saved).forEach(([name, value]) => {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    });
  }
}

describe('locked database rules', () => {
  describe('shapeProblems', () => {
    const locked = { rules: { '.read': false, '.write': false, a: { '.indexOn': ['x'] } } };

    it('accepts the locked shape', () => {
      expect(shapeProblems(locked)).toEqual([]);
      expect(shapeProblems({ rules: { '.read': false, '.write': false, a: { $b: { c: { '.indexOn': ['x'] } } } } }))
        .toEqual([]);
    });

    it.each([
      ['an open root', { rules: { '.read': 'auth !== null', '.write': false } }, '/ .read is "auth !== null", not false'],
      ['a missing root .write', { rules: { '.read': false } }, '/ .write is undefined, not false'],
      ['a .read below the root', { rules: { '.read': false, '.write': false, a: { '.read': false, '.indexOn': ['x'] } } }, '/a/.read below the root'],
      ['a .write below the root', { rules: { '.read': false, '.write': false, a: { b: { '.write': 'true' }, '.indexOn': ['x'] } } }, '/a/b/.write below the root'],
      ['a .validate deep down', { rules: { '.read': false, '.write': false, a: { $b: { c: { '.validate': false } }, '.indexOn': ['x'] } } }, '/a/$b/c/.validate below the root'],
      ['a branch without index', { rules: { '.read': false, '.write': false, a: {} } }, '/a holds no index'],
      ['an empty index', { rules: { '.read': false, '.write': false, a: { '.indexOn': [] } } }, '/a/.indexOn is [], not a list of children'],
      ['a value as node', { rules: { '.read': false, '.write': false, a: true } }, '/a is true, not a node'],
      ['a bad key', { rules: { '.read': false, '.write': false, 'a.b': { '.indexOn': ['x'] } } }, '/a.b: not a path segment'],
    ])('reports %s', (name, rules, problem) => {
      expect(shapeProblems(rules)).toContain(problem);
    });
  });

  describe('the template', () => {
    const template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8'));

    it('locks the root and holds only indexes below it', () => {
      expect(shapeProblems(template)).toEqual([]);
    });

    it('keeps the indexes of the functions\' queries and the three kept from before', () => {
      expect(sorted(indexesOf(template))).toEqual(sorted(expectedIndexes(false)));
    });
  });

  describe.each(TARGETS)('the built rules of %s (%s)', (project, env) => {
    const built = buildRules(projects.load(project), { env, project });

    it('lock the root and hold only indexes below it', () => {
      expect(shapeProblems(built)).toEqual([]);
    });

    it('keep the indexes, movementDetections\' only where it is enabled', () => {
      expect(sorted(indexesOf(built))).toEqual(sorted(expectedIndexes(detectionEnabled(project, env))));
    });

    it('are written alike, as JSON, by the gulp stream', async () => {
      expect(await gulpRules(project, env)).toEqual(built);
    });
  });

  it('covers projects with and without movement detection', () => {
    const withDetections = TARGETS.filter(([project, env]) => detectionEnabled(project, env));
    expect(withDetections.length).toBeGreaterThan(0);
    expect(withDetections.length).toBeLessThan(TARGETS.length);
  });
});
