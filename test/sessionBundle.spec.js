/** @jest-environment node */
// FA5: a build of session mode (firebaseAuth: false) carries no Firebase
// Authentication: Identity Toolkit and the Secure Token API are disabled
// where it runs, and the code must not be shipped at all.
//
// - webpack.config.js defines __FIREBASE_AUTH__, the project's
//   firebaseAuth as buildFirebaseAuth decides it (absent means true), and
//   global.d.ts declares it;
// - src/util/firebase.ts picks its implementation by that constant in a
//   way webpack resolves at build time: a production compile of
//   webpack.config.js itself (every entry, rule, alias and plugin, as
//   `npm run build:prod` runs it) in session mode holds no module of
//   firebase or @firebase and none of the hosts of Firebase
//   Authentication (identitytoolkit, securetoken), in no chunk;
// - the same check finds Firebase Authentication in such a build of
//   Firebase mode (so it can fail);
// - only src/util/firebaseAuthClient.ts (the facade's Firebase
//   implementation) loads firebase/app or firebase/auth; specs may mock
//   them.
//
// The compile changes only the mode (production), the minifier (skipped:
// it only ever removes code, so what is not in the unminified output is
// not in the production bundle) and emits nothing (shouldEmit).

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SESSION_PROJECT = 'lspl';

// The project config as projects/index.js loads it; with mockFirebaseAuthOff
// the test environment of the project sets firebaseAuth: false (lspl test
// has centralLoginOnly, as the switch needs). No file is changed.
let mockFirebaseAuthOff = false;
jest.mock('../projects', () => {
  const actual = jest.requireActual('../projects');
  return {
    ...actual,
    load: (name) => {
      const conf = actual.load(name);
      if (!mockFirebaseAuthOff) {
        return conf;
      }
      return {
        ...conf,
        environments: {
          ...conf.environments,
          test: { ...conf.environments.test, firebaseAuth: false },
        },
      };
    },
  };
});

// The config of `project` and the webpack it was made with (its own
// module registry: its plugins are instances of that webpack)
function loadWebpackConfig(project, firebaseAuthOff) {
  return loadWebpack(project, firebaseAuthOff).config;
}

function loadWebpack(project, firebaseAuthOff) {
  const saved = { project: process.env.npm_config_project, env: process.env.ENV, dev: process.env.DEV };
  process.env.npm_config_project = project;
  delete process.env.ENV;
  delete process.env.DEV;
  mockFirebaseAuthOff = firebaseAuthOff;
  let config;
  let webpackOfConfig;
  try {
    jest.isolateModules(() => {
      config = require('../webpack.config.js');
      webpackOfConfig = require('webpack');
    });
  } finally {
    mockFirebaseAuthOff = false;
    ['project', 'env', 'dev'].forEach((key) => {
      const name = { project: 'npm_config_project', env: 'ENV', dev: 'DEV' }[key];
      if (saved[key] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[key];
      }
    });
  }
  return { config, webpack: webpackOfConfig };
}

// The config comes from a module registry of its own: plugins are found by
// name.
const pluginOf = (config, name) => config.plugins.find(plugin => plugin.constructor.name === name);
const definitionsOf = config => pluginOf(config, 'DefinePlugin').definitions;

// A defined value as the code sees it (DefinePlugin takes code: true or 'true')
const valueOf = definition => JSON.parse(String(definition));

const FIREBASE_MODULE = /node_modules[\\/](firebase|@firebase)[\\/]/;
const AUTH_HOSTS = ['identitytoolkit', 'securetoken'];

// Compiles `config` with its own webpack in production mode, unminified,
// without emitting (`entry` replaces its entries where given): {modules,
// chunks, sources}
function compile({ config, webpack: webpackOfConfig }, entry) {
  const compiler = webpackOfConfig({
    ...config,
    mode: 'production',
    context: ROOT,
    ...(entry ? { entry } : {}),
    output: { ...config.output, clean: false },
    optimization: { ...(config.optimization || {}), minimize: false },
    performance: { hints: false },
  });
  compiler.hooks.shouldEmit.tap('sessionBundleSpec', () => false);
  return new Promise((resolve, reject) => {
    compiler.run((error, stats) => {
      compiler.close(() => undefined);
      if (error) {
        reject(error);
        return;
      }
      const json = stats.toJson({ all: false, modules: true, nestedModules: true, chunks: true, errors: true });
      if (json.errors.length > 0) {
        reject(new Error(json.errors.map(e => `${e.moduleName || ''}: ${e.message}`).join('\n').slice(0, 2000)));
        return;
      }
      const modules = [];
      const collect = list => (list || []).forEach((module) => {
        modules.push(module.name || module.identifier || '');
        collect(module.modules);
      });
      collect(json.modules);
      const sources = {};
      Object.keys(stats.compilation.assets).filter(name => name.endsWith('.js')).forEach((name) => {
        sources[name] = String(stats.compilation.assets[name].source());
      });
      resolve({ modules, chunks: json.chunks.map(chunk => (chunk.names || []).join(',')), sources });
    });
  });
}

const filesUnder = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) {
    return filesUnder(full);
  }
  return /\.(js|jsx|ts|tsx)$/.test(entry.name) ? [full] : [];
});

const LOADS_FIREBASE_AUTH = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`](?:@?firebase\/(?:app|auth)|@firebase\/(?:app|auth)[^'"`]*)['"`]/;

describe('a build of session mode (firebaseAuth: false)', () => {
  describe('webpack.config.js', () => {
    it('defines __FIREBASE_AUTH__ true for a project of Firebase mode', () => {
      const definitions = definitionsOf(loadWebpackConfig('lszt', false));

      expect(Object.keys(definitions)).toContain('__FIREBASE_AUTH__');
      expect(valueOf(definitions.__FIREBASE_AUTH__)).toBe(true);
      expect(definitions.__CONF__.firebaseAuth).toBe(true);
    });

    it('defines __FIREBASE_AUTH__ false where the project sets firebaseAuth: false', () => {
      const definitions = definitionsOf(loadWebpackConfig(SESSION_PROJECT, true));

      expect(Object.keys(definitions)).toContain('__FIREBASE_AUTH__');
      expect(valueOf(definitions.__FIREBASE_AUTH__)).toBe(false);
      expect(definitions.__CONF__.firebaseAuth).toBe(false);
    });

    it('is declared as a boolean in global.d.ts', () => {
      expect(fs.readFileSync(path.join(ROOT, 'global.d.ts'), 'utf8'))
        .toMatch(/declare var __FIREBASE_AUTH__: boolean;/);
    });
  });

  it('holds no Firebase Authentication in the whole app', async () => {
    const { modules, chunks, sources } = await compile(loadWebpack(SESSION_PROJECT, true));

    expect(modules.filter(name => FIREBASE_MODULE.test(name))).toEqual([]);
    expect(chunks.filter(name => /firebase/i.test(name))).toEqual([]);
    Object.entries(sources).forEach(([name, source]) => {
      AUTH_HOSTS.forEach((host) => {
        expect([name, host, source.includes(host)]).toEqual([name, host, false]);
      });
    });
    // the check saw the app: the facade and the sign-in are in it
    expect(modules.some(name => /src[\\/]util[\\/]firebase\.ts/.test(name))).toBe(true);
    expect(modules.some(name => /src[\\/]modules[\\/]auth[\\/]sagas\.ts/.test(name))).toBe(true);
  }, 180000);

  it('finds Firebase Authentication in a build of Firebase mode', async () => {
    // The facade alone with the config of Firebase mode: quicker, and
    // enough to show that the check finds it
    const { modules, sources } = await compile(loadWebpack('lszt', false), path.join(ROOT, 'src/util/firebase.ts'));

    expect(modules.some(name => FIREBASE_MODULE.test(name))).toBe(true);
    expect(Object.values(sources).some(source => source.includes('identitytoolkit'))).toBe(true);
  }, 180000);

  describe('the sources', () => {
    const SOURCES = filesUnder(path.join(ROOT, 'src'))
      .map(file => path.relative(ROOT, file))
      .filter(file => !/\.spec\.[jt]sx?$/.test(file))
      .sort();

    it('recognise a load of Firebase Authentication', () => {
      [
        "import { getAuth } from 'firebase/auth';",
        "import { initializeApp } from 'firebase/app';",
        "const auth = require('firebase/auth');",
        "await import('firebase/auth')",
        "import x from '@firebase/auth';",
      ].forEach(statement => expect(statement).toMatch(LOADS_FIREBASE_AUTH));
      expect("import { getIdToken } from './firebase';").not.toMatch(LOADS_FIREBASE_AUTH);
    });

    it('load firebase/app and firebase/auth only in src/util/firebaseAuthClient.ts', () => {
      const loaders = SOURCES.filter(file => LOADS_FIREBASE_AUTH.test(fs.readFileSync(path.join(ROOT, file), 'utf8')));

      expect(loaders).toEqual([path.join('src', 'util', 'firebaseAuthClient.ts')]);
    });
  });
});
