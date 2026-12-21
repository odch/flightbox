/** @jest-environment node */
// FA6: Cypress runs twice, each run for its project config:
//
//   cypress-testing, cypress-testing-api   Firebase mode against the
//                                          deployed cypress-testing project
//   cypress-sessions                       session mode on the emulators
//
// tasks/cypressRunConfig.js derives what the specs need from the project
// config, as the app's build does (buildFirebaseAuth,
// buildFunctionsOrigin of tasks/generateServerConfig.js):
// {authMode, functionsOrigin, databaseUrl}. cypress.config.js hands it to
// the specs as Cypress.expose(...) for the project the run names
// (npm_config_project, i.e. `--project=<name>` as `npm start` takes it);
// without one it is cypress-testing, the run of today. A project without
// a database URL fails the run before any spec.
const path = require('path');
const { cypressRunConfigOf } = require('../tasks/cypressRunConfig');

const FIREBASE_RUN = {
  authMode: 'firebase',
  functionsOrigin: 'https://europe-west1-cypress-testing.cloudfunctions.net',
  databaseUrl: 'https://cypress-testing-eu.europe-west1.firebasedatabase.app',
};

const SESSION_RUN = {
  authMode: 'session',
  functionsOrigin: 'http://127.0.0.1:5001/demo-cypress-sessions/europe-west1',
  databaseUrl: 'http://127.0.0.1:9000/?ns=demo-cypress-sessions-default-rtdb',
};

// cypress.config.js as Cypress loads it, with npm_config_project as given
function cypressConfigWith(project) {
  const saved = process.env.npm_config_project;
  if (project === undefined) {
    delete process.env.npm_config_project;
  } else {
    process.env.npm_config_project = project;
  }
  try {
    let config;
    jest.isolateModules(() => {
      config = require(path.join('..', 'cypress.config.js'));
    });
    return config;
  } finally {
    if (saved === undefined) {
      delete process.env.npm_config_project;
    } else {
      process.env.npm_config_project = saved;
    }
  }
}

describe('the run config of Cypress (FA6)', () => {
  describe('cypressRunConfigOf', () => {
    it('is Firebase mode against the deployed project for cypress-testing', () => {
      expect(cypressRunConfigOf('cypress-testing')).toEqual(FIREBASE_RUN);
    });

    it('is the same for cypress-testing-api, which extends it', () => {
      expect(cypressRunConfigOf('cypress-testing-api')).toEqual(FIREBASE_RUN);
    });

    it('is session mode on the emulators for cypress-sessions', () => {
      expect(cypressRunConfigOf('cypress-sessions')).toEqual(SESSION_RUN);
    });

    // projects.load of the real configs, with `name`'s test environment
    // changed by `change`
    const runConfigWithChanged = (name, change) => {
      let result;
      jest.isolateModules(() => {
        jest.doMock('../projects', () => {
          const actual = jest.requireActual('../projects');
          return {
            ...actual,
            load: loaded => {
              const conf = actual.load(loaded);
              return loaded === name
                ? { ...conf, environments: { ...conf.environments, test: change(conf.environments.test) } }
                : conf;
            },
          };
        });
        const { cypressRunConfigOf: runConfigOf } = require('../tasks/cypressRunConfig');
        result = () => runConfigOf(name);
      });
      jest.dontMock('../projects');
      return result;
    };

    it('fails loudly for a project without a test database URL', () => {
      const run = runConfigWithChanged('cypress-testing', test => ({ ...test, firebaseDatabaseUrl: undefined }));

      expect(run).toThrow(/firebaseDatabaseUrl/);
    });

    // The suite signs in as admin and deletes the project's movements
    it.each([['lszt'], ['lspv'], ['lspl']])('refuses the real aerodrome %s', project => {
      expect(() => cypressRunConfigOf(project)).toThrow(/Cypress runs only against .*"/);
    });

    it('refuses a Firebase-mode run against another Firebase project', () => {
      const run = runConfigWithChanged('cypress-testing-api', test => ({ ...test, firebaseProjectId: 'odch-lszt' }));

      expect(run).toThrow(/only the cypress-testing Firebase project/);
    });

    it('refuses a session-mode run on a project that is no demo-* project', () => {
      const run = runConfigWithChanged('cypress-sessions', test => {
        const { functionsOrigin, ...rest } = test;
        return { ...rest, firebaseProjectId: 'odch-lspl' };
      });

      expect(run).toThrow(/demo-\* project/);
    });

    it('refuses a session-mode run against a database that is not on this machine', () => {
      const run = runConfigWithChanged('cypress-sessions', test => ({
        ...test, firebaseDatabaseUrl: 'https://odch-lspl.europe-west1.firebasedatabase.app',
      }));

      expect(run).toThrow(/database emulator on 127\.0\.0\.1 or localhost/);
    });

    it('refuses a run whose project is not in the mode of its run', () => {
      const sessions = require('../projects').load('cypress-sessions').environments.test;
      const run = runConfigWithChanged('cypress-testing', test => ({
        ...test,
        firebaseAuth: false,
        centralLoginOnly: true,
        passkeysEnabled: false,
        centralLogin: sessions.centralLogin,
        loginForm: 'email',
      }));

      expect(run).toThrow(/is in session mode, its Cypress run expects firebase mode/);
    });

    it('fails loudly for an unknown project', () => {
      expect(() => cypressRunConfigOf('no-such-project')).toThrow();
    });
  });

  describe('cypress.config.js', () => {
    it('exposes the run of today without a project', () => {
      expect(cypressConfigWith(undefined).expose).toEqual(expect.objectContaining(FIREBASE_RUN));
    });

    it('exposes the run of the project named', () => {
      expect(cypressConfigWith('cypress-testing-api').expose).toEqual(expect.objectContaining(FIREBASE_RUN));
      expect(cypressConfigWith('cypress-sessions').expose).toEqual(expect.objectContaining(SESSION_RUN));
    });

    it('keeps the specs, the support file and the app under test', () => {
      const { e2e } = cypressConfigWith('cypress-sessions');

      expect(e2e.specPattern).toBe('cypress/integration/**/*_spec.{js,jsx,ts,tsx}');
      expect(e2e.supportFile).toBe('cypress/support/e2e.js');
      expect(e2e.baseUrl).toBe('http://0.0.0.0:8080/');
    });
  });
});
