// The Cypress specs and support files go through the app API for their
// data: they seed, read back, change and remove movements there, as the app
// does. The database itself only gets the requests the rules must refuse,
// sent by cy.databaseRequest of cypress/support/commands.js. Every file
// under cypress/ is checked, also ones added later.
const fs = require('fs');
const path = require('path');

const CYPRESS_DIR = path.join(__dirname, '..', 'cypress');
const COMMANDS = path.join('support', 'commands.js');

const filesUnder = dir => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'downloads' || entry.name === 'screenshots' || entry.name === 'videos'
        ? []
        : filesUnder(full);
    }
    return /\.(js|jsx|ts|tsx|md)$/.test(entry.name) ? [full] : [];
  });

const CYPRESS_FILES = filesUnder(CYPRESS_DIR)
  .map(file => path.relative(CYPRESS_DIR, file))
  .sort();

const sourceOf = file => fs.readFileSync(path.join(CYPRESS_DIR, file), 'utf8');

describe('cypress', () => {
  describe('no direct database access', () => {
    it('checks the specs, the support files and the docs', () => {
      expect(CYPRESS_FILES).toEqual(expect.arrayContaining([
        COMMANDS,
        path.join('support', 'e2e.js'),
        'CYPRESS_TESTING_SETUP.md',
        path.join('integration', 'movements', 'associated_movements_spec.js'),
      ]));
    });

    it.each(CYPRESS_FILES)('%s does not use the database SDK', file => {
      const source = sourceOf(file);

      expect(source).not.toMatch(/\bgetRef\b/);
      expect(source).not.toMatch(/firebase\/database/);
      expect(source).not.toMatch(/firebase\.database\b/);
      expect(source).not.toMatch(/['"]firebase-admin/);
    });

    it.each(CYPRESS_FILES.filter(file => file !== COMMANDS && !file.endsWith('.md')))(
      '%s sends the database no request of its own', file => {
        const source = sourceOf(file);

        expect(source).not.toMatch(/firebasedatabase\.app|firebaseio\.com/);
        expect(source).not.toMatch(/databaseUrl/);
        expect(source).not.toMatch(/\.json\?auth=/);
      });
  });
});
