// The admin reports read their data through the app API only: none of their
// modules may query the database from the browser any more (the movement
// nodes are going to be closed for clients, and the API answers only the
// fields each report prints). The Firebase module is used only for the ID
// token of the requests.
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..');

const REPORT_MODULES = [
  'util/MovementReport.ts',
  'util/LandingsReport.ts',
  'util/YearlySummaryReport.ts',
  'util/InvoicesReportData.ts',
  'util/InvoicesReport.ts',
  'util/InvoicesExcelReport.ts',
  'util/report.ts',
  'modules/reports/remote.ts',
  'modules/reports/failures.ts',
  'modules/reports/sagas.ts',
  'modules/reports/actions.ts',
  'modules/reports/reducer.ts',
  'modules/reports/index.ts',
];

const sourceOf = (file: string): string => fs.readFileSync(path.join(SRC, file), 'utf8');

// Every import or require of the app's Firebase module (./firebase,
// ../util/firebase, ...), as one line
const firebaseModuleImports = (source: string): string[] =>
  (source.match(/import[^;]*?from\s*['"](?:\.\.?\/)+(?:util\/)?firebase['"]|require\(\s*['"](?:\.\.?\/)+(?:util\/)?firebase['"]\s*\)/g)
    || []).map(statement => statement.replace(/\s+/g, ' '));

describe('modules', () => {
  describe('reports', () => {
    describe('no database reads', () => {
      it.each(REPORT_MODULES)('%s does not use the Firebase database', file => {
        const source = sourceOf(file);

        expect(source).not.toMatch(/['"]firebase\/database['"]/);
        expect(source).not.toMatch(/['"]firebase-admin/);
        expect(source).not.toMatch(/\b(?:orderByChild|startAt|endAt)\s*\(/);
      });

      it.each(REPORT_MODULES)('%s takes nothing but the ID token from the Firebase module', file => {
        firebaseModuleImports(sourceOf(file)).forEach(statement => {
          expect(statement).toMatch(/^import \{ ?getIdToken ?\} from /);
        });
      });

      it('reads the data of each report through its loader of the app API', () => {
        expect(sourceOf('util/MovementReport.ts')).toMatch(/\bloadAirstatCsv\b/);
        expect(sourceOf('util/YearlySummaryReport.ts')).toMatch(/\b(?:loadAirstatCsv|MovementReport)\b/);
        expect(sourceOf('util/LandingsReport.ts')).toMatch(/\bloadLandingArrivals\b/);
        expect(sourceOf('util/InvoicesReportData.ts')).toMatch(/\bloadInvoiceArrivals\b/);
        expect(sourceOf('modules/reports/remote.ts')).toMatch(/\bappApiRequest\b/);
      });

      // The airstat CSV comes from the server's engine: the browser no longer
      // derives it from movements, nor loads reference data for it
      it('builds no airstat CSV in the browser', () => {
        const source = sourceOf('util/MovementReport.ts');

        expect(source).not.toMatch(/\bwriteCsv\b/);
        expect(source).not.toMatch(/\bgetAirstatType\b/);
        expect(source).not.toMatch(/\bcompareAscending\b/);
        expect(source).not.toMatch(/\bItemsArray\b/);
        expect(source).not.toMatch(/['"]\.\/(?:aircrafts|aerodromes)['"]/);
      });

      // The request helper and the error mapping of the other reports: no
      // request of its own
      it('asks for the airstat CSV through the request helper of the app API', () => {
        expect(sourceOf('modules/reports/remote.ts')).not.toMatch(/\bfetch\s*\(/);
      });
    });
  });
});
