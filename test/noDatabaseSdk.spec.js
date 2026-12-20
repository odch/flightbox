// The web client reaches its data through the app API only and signs in
// with Firebase Auth: it loads no Realtime Database SDK (nor the Admin SDK)
// and the build defines no database URL or name. Every file under src/ is
// checked, specs included and also ones added later: a spec has no reason
// to mock the database SDK either.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src');

const filesUnder = dir => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return filesUnder(full);
    }
    return /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(entry.name) ? [full] : [];
  });

const SRC_FILES = filesUnder(SRC_DIR)
  .map(file => path.relative(ROOT, file))
  .sort();

const sourceOf = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

// A module specifier of the database SDK (also compat and the scoped
// package) or of the Admin SDK, also a subpath ('firebase/database/...',
// 'firebase-admin/database')
const FORBIDDEN_MODULE = String.raw`(?:@?firebase\/(?:compat\/)?database|firebase-admin)(?:\/[^'"\x60]*)?`;

// Every way a file can load a module or hand its name to jest:
// import ... from 'x', import 'x', import('x'), require('x'),
// require.resolve('x'), jest.mock('x'), jest.requireActual('x'), ...
const LOADS_FORBIDDEN_MODULE = new RegExp(
  String.raw`(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire(?:\.resolve)?\s*\(\s*|\bjest\.\w+\s*\(\s*)` +
  `['"\\x60]${FORBIDDEN_MODULE}['"\\x60]`
);

const DATABASE_DEFINES = ['__FIREBASE_DATABASE_URL__', '__FIREBASE_DATABASE_NAME__'];

describe('web client', () => {
  describe('no Realtime Database SDK', () => {
    it('checks every source file and spec under src/', () => {
      expect(SRC_FILES).toEqual(expect.arrayContaining([
        path.join('src', 'util', 'firebase.ts'),
        path.join('src', 'util', 'firebase.spec.ts'),
        path.join('src', 'modules', 'movements', 'remote.ts'),
        path.join('src', 'modules', 'movements', 'remote.spec.ts'),
      ]));
    });

    it.each([
      "import { getDatabase } from 'firebase/database';",
      'import {ref} from "firebase/database";',
      "import 'firebase/database';",
      "const db = require('firebase/database');",
      "const admin = require('firebase-admin');",
      "import { getDatabase } from 'firebase-admin/database';",
      "jest.mock('firebase/database', () => ({}));",
      "jest.requireActual('firebase/database')",
      "await import('firebase/database')",
      "import x from 'firebase/database/dist/index.cjs';",
      "import { getDatabase } from 'firebase/compat/database';",
      "import { getDatabase } from '@firebase/database';",
    ])('recognises %s', statement => {
      expect(statement).toMatch(LOADS_FORBIDDEN_MODULE);
    });

    it.each([
      "import { getAuth } from 'firebase/auth';",
      "import { initializeApp } from 'firebase/app';",
      "import { getIdToken } from '../util/firebase';",
      "expect(source).not.toMatch(/['\"]firebase\\/database['\"]/);",
    ])('lets %s pass', statement => {
      expect(statement).not.toMatch(LOADS_FORBIDDEN_MODULE);
    });

    it.each(SRC_FILES)('%s does not load the database or the Admin SDK', file => {
      expect(sourceOf(file)).not.toMatch(LOADS_FORBIDDEN_MODULE);
    });

    it.each(SRC_FILES)('%s uses no database define', file => {
      const source = sourceOf(file);

      DATABASE_DEFINES.forEach(define => {
        expect(source).not.toContain(define);
      });
    });
  });

  describe('build', () => {
    it('webpack.config.js defines no database URL or name', () => {
      const source = sourceOf('webpack.config.js');

      // The file is the one that holds the defines
      expect(source).toContain('__FIREBASE_API_KEY__');
      DATABASE_DEFINES.forEach(define => {
        expect(source).not.toContain(define);
      });
    });

    it('global.d.ts declares no database define', () => {
      const source = sourceOf('global.d.ts');

      expect(source).toContain('__FIREBASE_API_KEY__');
      DATABASE_DEFINES.forEach(define => {
        expect(source).not.toContain(define);
      });
    });
  });
});
