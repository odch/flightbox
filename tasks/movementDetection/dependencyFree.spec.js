/** @jest-environment node */
'use strict';

const fs = require('fs');
const path = require('path');

// The job runs on a bare GitHub runner without `npm ci`, so runtime files
// may only require Node built-ins, files in this folder, the project
// loader, the server config builder and the Zurich time helpers (spec 3.A). Specs, testing/** and
// fixtures/** are exempt.
const ALLOWED_BUILTINS = ['zlib', 'fs', 'path'];
const ALLOWED_OUTSIDE = [
  path.resolve(__dirname, '../../projects'),
  path.resolve(__dirname, '../generateServerConfig'),
  path.resolve(__dirname, '../../functions/reports/airstat/zurichTime'),
];
const EXEMPT_DIRS = ['testing', 'fixtures'];

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
}

const all = walk(__dirname);
const isSpec = file => /\.spec\.[cm]?js$/.test(file);
const runtimeFiles = all.filter(file => /\.[cm]?js$/.test(file) && !isSpec(file)
  && !EXEMPT_DIRS.includes(path.relative(__dirname, file).split(path.sep)[0]));
const specFiles = all.filter(isSpec);

describe('tasks', () => {
  describe('movementDetection/dependencyFree', () => {
    it('finds the runtime files', () => {
      expect(runtimeFiles.map(file => path.relative(__dirname, file)).sort()).toEqual(expect.arrayContaining([
        'adsb.js', 'config.js', 'dates.js', 'detect.js', 'geo.js', 'ogn.js', 'payload.js', 'plan.js', 'post.js', 'run.js',
        'tar.js',
      ]));
    });

    it.each(runtimeFiles.map(file => [path.relative(__dirname, file), file]))(
      '%s requires only allowed modules',
      (name, file) => {
        const source = fs.readFileSync(file, 'utf8');
        expect(source).not.toMatch(/^\s*(?:import|export)\b/m);
        expect(source).not.toMatch(/\bimport\s*\(/);

        const calls = source.match(/\brequire\s*\(/g) || [];
        const requests = [...source.matchAll(/\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g)].map(match => match[2]);
        expect(requests).toHaveLength(calls.length);

        requests.forEach(request => {
          if (!request.startsWith('.')) {
            expect(ALLOWED_BUILTINS).toContain(request);
            return;
          }
          const resolved = path.resolve(path.dirname(file), request).replace(/\.js$/, '');
          const inside = resolved.startsWith(__dirname + path.sep)
            && !EXEMPT_DIRS.includes(path.relative(__dirname, resolved).split(path.sep)[0]);
          expect(inside || ALLOWED_OUTSIDE.includes(resolved)).toBe(true);
        });
      }
    );

    it.each(specFiles.map(file => [path.relative(__dirname, file), file]))(
      '%s runs in the node environment',
      (name, file) => {
        expect(fs.readFileSync(file, 'utf8').startsWith('/** @jest-environment node */')).toBe(true);
      }
    );
  });
});
