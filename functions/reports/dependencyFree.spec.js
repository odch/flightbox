'use strict';

const fs = require('fs');
const path = require('path');

// The domain, the use cases and the adapter of the report data are required
// by src specs in the CI job that installs only the root dependencies, and
// must not add packages to the function's cold start. So they are CommonJS
// and may only require relative files of this folder, never the HTTP layer
// (which loads firebase-admin and firebase-functions) nor the slice index.
const LAYERS = ['domain', 'application', 'adapters'];
const HTTP_DIR = path.join(__dirname, 'http');
const SLICE_INDEX = path.join(__dirname, 'index.js');

function sourceFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(file);
    }
    return /\.[cm]?js$/.test(entry.name) && !/\.spec\.[cm]?js$/.test(entry.name) ? [file] : [];
  });
}

// The file a relative require loads, as Node resolves it
function resolvedFile(from, request) {
  const base = path.resolve(path.dirname(from), request);
  return [base, `${base}.js`, path.join(base, 'index.js')]
    .find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || null;
}

describe('functions', () => {
  describe('reports (report data)', () => {
    const filesByLayer = LAYERS.map(layer => [layer, sourceFiles(path.join(__dirname, layer))]);
    const files = filesByLayer.flatMap(([, layerFiles]) => layerFiles);

    it('finds the files of the domain, the use cases and the adapters', () => {
      // [layer, has files], so a failure names the layer
      expect(filesByLayer.map(([layer, layerFiles]) => [layer, layerFiles.length > 0]))
        .toEqual(LAYERS.map(layer => [layer, true]));
    });

    // it.each refuses an empty table, so the files are checked only once
    // there are any (the test above fails without them)
    const rows = files.map(file => [path.relative(__dirname, file), file]);
    (rows.length > 0 ? it.each(rows) : it.skip.each([['(no files)', null]]))(
      '%s loads only relative files of the report data, never the HTTP layer',
      (name, file) => {
        const source = fs.readFileSync(file, 'utf8');
        expect(source).not.toMatch(/^\s*(?:import|export)\b/m);
        expect(source).not.toMatch(/\bimport\s*\(/);

        const calls = source.match(/\brequire\s*\(/g) || [];
        const requests = [...source.matchAll(/\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g)]
          .map(match => match[2]);

        // Every require is a static string
        expect(requests).toHaveLength(calls.length);
        requests.forEach(request => {
          expect(request).toMatch(/^\.\.?\//);
          const resolved = resolvedFile(file, request);
          expect({ request, resolved }).toEqual({ request, resolved: expect.any(String) });
          expect(resolved.startsWith(__dirname + path.sep)).toBe(true);
          expect(resolved.startsWith(HTTP_DIR + path.sep)).toBe(false);
          expect(resolved).not.toBe(SLICE_INDEX);
        });
      }
    );
  });
});
