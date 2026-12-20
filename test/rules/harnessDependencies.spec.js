/**
 * @jest-environment node
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { isBuiltin } = require('module');

// The specs in test/rules run in the root jest run (test:app). The PR
// build job installs only the root packages, not functions/node_modules,
// so whatever these specs load, also from functions/, may need only Node's
// own modules and the root package's dependencies. Locally
// functions/node_modules is there (jest.config.js lists it in
// moduleDirectories), so a missing package would only fail in CI.

const ROOT = path.join(__dirname, '..', '..');
const PACKAGE = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const ROOT_PACKAGES = new Set([
  ...Object.keys(PACKAGE.dependencies || {}),
  ...Object.keys(PACKAGE.devDependencies || {}),
]);

const REQUIRE = /\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g;

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
}

function resolveRelative(from, specifier) {
  const base = path.resolve(path.dirname(from), specifier);
  const candidate = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')]
    .find(file => fs.existsSync(file) && fs.statSync(file).isFile());
  if (!candidate) {
    throw new Error(`${path.relative(ROOT, from)}: cannot resolve ${specifier}`);
  }
  return candidate;
}

function packageName(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

// Every package a file loads, directly or through the files it loads:
// [[package, file that requires it]].
function packagesLoadedBy(entries) {
  const seen = new Set();
  const packages = [];
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    if (!file.endsWith('.js')) {
      continue;
    }
    const source = stripComments(fs.readFileSync(file, 'utf8'));
    for (const [, , specifier] of source.matchAll(REQUIRE)) {
      if (specifier.startsWith('.')) {
        queue.push(resolveRelative(file, specifier));
      } else {
        packages.push([specifier, path.relative(ROOT, file)]);
      }
    }
  }
  return { packages, files: seen };
}

const SPECS = fs.readdirSync(__dirname)
  .filter(name => name.endsWith('.spec.js'))
  .map(name => path.join(__dirname, name));

describe('test/rules harness dependencies', () => {
  it('finds the specs and the functions code they load', () => {
    const { files } = packagesLoadedBy(SPECS);
    const relative = [...files].map(file => path.relative(ROOT, file));

    expect(relative).toEqual(expect.arrayContaining([
      'test/rules/emulatorWrites.spec.js',
      'test/rules/emulatorWrites.js',
      'test/rules/lockedRules.spec.js',
      'tasks/processFirebaseRules.js',
      'tasks/generateServerConfig.js',
      'functions/api/http/centralLoginConfig.js',
    ]));
  });

  it('loads only Node modules and the root package\'s dependencies', () => {
    const missing = packagesLoadedBy(SPECS).packages
      .filter(([specifier]) => !isBuiltin(specifier) && !ROOT_PACKAGES.has(packageName(specifier)))
      .map(([specifier, file]) => `${specifier} (from ${file})`);

    expect(missing).toEqual([]);
  });

  it('would see a functions package loaded by the harness', () => {
    // The check itself: the repository adapter needs firebase-admin.
    const repository = path.join(ROOT, 'functions/movements/adapters/rtdbMovementRepository.js');
    const loaded = packagesLoadedBy([repository]).packages.map(([specifier]) => specifier);

    expect(loaded).toContain('firebase-admin/database');
    expect(ROOT_PACKAGES.has('firebase-admin')).toBe(false);
  });
});
