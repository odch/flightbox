// The operator check reads its day, rows, pilot hints and link candidates
// through the app API only: the movement detection node is closed for
// clients, so none of its modules may read the database from the browser.
// The Firebase module is used only for the ID token of the requests. Every
// file of the module is checked, also ones added later.
export {};

const fs = require('fs');
const path = require('path');

const MODULE_DIR = __dirname;
const SRC = path.join(__dirname, '..', '..');

const MODULE_FILES: string[] = fs.readdirSync(MODULE_DIR)
  .filter((file: string) => /\.(ts|tsx|js)$/.test(file) && !/\.spec\.(ts|tsx|js)$/.test(file))
  .sort();

const sourceOf = (file: string): string => fs.readFileSync(path.join(MODULE_DIR, file), 'utf8');

// Every import or require of the app's Firebase module (./firebase,
// ../util/firebase, ...), as one line
const firebaseModuleImports = (source: string): string[] =>
  (source.match(/import[^;]*?from\s*['"](?:\.\.?\/)+(?:util\/)?firebase['"]|require\(\s*['"](?:\.\.?\/)+(?:util\/)?firebase['"]\s*\)/g)
    || []).map(statement => statement.replace(/\s+/g, ' '));

// The body of the saga that prefills the wizard from a row of the check
function prefillSagaBody(): string {
  const source = fs.readFileSync(path.join(SRC, 'modules', 'movements', 'sagas.ts'), 'utf8');
  const start = source.indexOf('export function* getDefaultValuesFromDetection');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = source.indexOf('\n}\n', start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe('modules', () => {
  describe('movementDetections', () => {
    describe('no database reads', () => {
      it('checks the module files', () => {
        expect(MODULE_FILES).toEqual(expect.arrayContaining(['remote.ts', 'sagas.ts', 'actions.ts', 'reducer.ts']));
      });

      it.each(MODULE_FILES)('%s does not use the Firebase database', file => {
        const source = sourceOf(file);

        expect(source).not.toMatch(/['"]firebase\/database['"]/);
        expect(source).not.toMatch(/['"]firebase-admin/);
        expect(source).not.toMatch(/\bonValue\b/);
        expect(source).not.toMatch(/\bloadValue\b/);
        expect(source).not.toMatch(/\bloadLimited\b/);
        expect(source).not.toMatch(/\bloadRecentByImmatriculation\b/);
        expect(source).not.toMatch(/\b(?:orderByChild|equalTo|limitToLast|startAt|endAt)\s*\(/);
      });

      it.each(MODULE_FILES)('%s takes nothing but the ID token from the Firebase module', file => {
        firebaseModuleImports(sourceOf(file)).forEach(statement => {
          expect(statement).toMatch(/^import \{ ?getIdToken ?\} from /);
        });
      });

      it('reads the day, rows, hints and candidates through the app API', () => {
        const remote = sourceOf('remote.ts');
        expect(remote).toMatch(/\bappApiRequest\b/);
        expect(remote).not.toMatch(/\bfetch\s*\(/);
        ['loadDay', 'loadDayVersion', 'loadRow', 'loadPilotHints', 'loadLinkCandidates'].forEach(name => {
          expect(remote).toMatch(new RegExp(`export (?:async )?function ${name}\\b`));
        });
      });

      it('prefills the wizard from the row of the API, not from the database', () => {
        const body = prefillSagaBody();
        expect(body).not.toMatch(/\bloadValue\b/);
        expect(body).not.toMatch(/\bfirebase\(/);
        expect(body).not.toMatch(/\/movementDetections\//);
        expect(body).toMatch(/\bdetectionsRemote\.loadRow\b/);
      });
    });
  });
});
