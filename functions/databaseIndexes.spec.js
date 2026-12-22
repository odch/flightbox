'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const projects = require('../projects');
const { buildRules } = require('../tasks/processFirebaseRules');
const { mergeEnvironment } = require('../tasks/generateServerConfig');
const {
  DYNAMIC_QUERIES, scanQueries, serverQueries, indexOnOf, stripComments,
} = require('./testing/databaseQueries');

// Every ordered query of the deployed functions code runs on an index of
// the built database rules, for every project and env the build makes
// (gulpfile.js and .github/scripts/deploy-cypress-testing.sh build them
// with buildRules from projects.load). Since PR I3c the rules hold nothing
// but these indexes below the root; a query without one makes the server
// send the whole node. Here, in the functions run (CI job
// build_functions), as a change of a query is a change of functions/.

const PROJECT_NAMES = fs.readdirSync(path.join(__dirname, '..', 'projects'))
  .filter(file => file.endsWith('.json') && file !== 'default.json')
  .map(file => file.replace(/\.json$/, ''))
  .sort();

const TARGETS = PROJECT_NAMES.flatMap(project =>
  Object.keys(projects.load(project).environments).map(env => [project, env]));

const DETECTION_NODE = 'movementDetections';

const detectionEnabled = (project, env) =>
  mergeEnvironment(project, projects.load(project), env).movementDetectionEnabled === true;

describe('database indexes', () => {
  const { queries, unresolved, unused } = serverQueries();

  describe('the scan of the functions code', () => {
    it('resolves every ordered query to its node and child', () => {
      expect(unresolved).toEqual([]);
    });

    it('lists no query in DYNAMIC_QUERIES that the code no longer sends', () => {
      expect(unused).toEqual([]);
    });

    it('finds the queries written with a literal path', () => {
      expect(queries).toEqual(expect.arrayContaining([
        expect.objectContaining({ file: 'api/fetchAerodromeStatus.js', path: 'status', child: 'timestamp' }),
        expect.objectContaining({ file: 'anonymizeMovements.js', path: 'departures', child: 'dateTime' }),
        expect.objectContaining({ file: 'anonymizeMovements.js', path: 'arrivals', child: 'dateTime' }),
      ]));
    });

    it('finds the queries of the PPR requests', () => {
      const ppr = queries.filter(query => query.path === 'pprRequests').map(query => query.child).sort();
      expect(ppr).toEqual(['createdBy', 'negativeTimestamp']);
    });

    it('finds the queries of the instance sessions (by kind and by expiry)', () => {
      const sessions = queries.filter(query => query.path === 'sessions');
      expect([...new Set(sessions.map(query => query.child))].sort()).toEqual(['expiresAt', 'kind']);
      expect([...new Set(sessions.map(query => query.file))])
        .toEqual(['sessions/adapters/rtdbSessionStore.js']);
    });

    it('both queries of the movement list, whose child is a variable', () => {
      const list = queries.filter(query => query.file === 'movements/adapters/rtdbMovementList.js')
        .map(query => `${query.path} ${query.child}`).sort();
      expect(list).toEqual([
        'arrivals createdBy_orderKey', 'arrivals negativeTimestamp',
        'departures createdBy_orderKey', 'departures negativeTimestamp',
      ]);
    });

    it('leaves out comments, specs and the testing helpers', () => {
      const files = new Set(scanQueries().map(query => query.file));
      expect([...files].filter(file => file.endsWith('.spec.js') || file.split('/').includes('testing')))
        .toEqual([]);
      // rtdbMovementList.js names its queries in a comment as well
      expect(scanQueries().filter(query => query.file === 'movements/adapters/rtdbMovementList.js'))
        .toHaveLength(1);
      expect(stripComments("a // b('x')\nc('https://x') /* d\ne */")).toBe(`a \nc('https://x') ${' '.repeat(4)}\n${' '.repeat(4)}`);
    });

    it('counts a query by value as one on the index .value', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queries-'));
      const file = path.join(dir, 'byValue.js');
      fs.writeFileSync(file, "db.ref('/x').orderByValue().once('value');\n");
      try {
        expect(scanQueries([file])).toEqual([
          expect.objectContaining({ path: 'x', child: '.value' }),
        ]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('needs an entry for a query whose node the code builds', () => {
      const scanned = [{ file: 'x/new.js', line: 1, arg: "'when'", child: 'when', path: null }];
      expect(serverQueries(scanned).unresolved).toEqual(scanned);
      expect(DYNAMIC_QUERIES.every(entry => entry.paths.length > 0)).toBe(true);
    });
  });

  describe('indexOnOf', () => {
    const rules = {
      rules: {
        a: { '.indexOn': 'x' },
        b: { $day: { c: { '.indexOn': ['y', 'z'] } } },
      },
    };

    it('reads an index as an array, through a wildcard', () => {
      expect(indexOnOf(rules, 'a')).toEqual(['x']);
      expect(indexOnOf(rules, 'b/$date/c')).toEqual(['y', 'z']);
      expect(indexOnOf(rules, 'b/2026-01-01/c')).toEqual([]);
      expect(indexOnOf(rules, 'missing/node')).toEqual([]);
    });
  });

  describe.each(TARGETS)('the built rules of %s (%s)', (project, env) => {
    const rules = buildRules(projects.load(project), { env, project });
    const expected = queries.filter(query =>
      query.path.split('/')[0] !== DETECTION_NODE || detectionEnabled(project, env));

    it('index every child the functions order a node by', () => {
      const missing = expected
        .filter(query => !indexOnOf(rules, query.path).includes(query.child))
        .map(query => `${query.path} .indexOn ${query.child} (${query.file}:${query.line})`);
      expect([...new Set(missing)]).toEqual([]);
    });
  });
});
