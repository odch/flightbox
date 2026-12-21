/** @jest-environment node */
'use strict';

// FA3: how the API authenticates follows the project config's
// firebaseAuth (tasks/generateServerConfig.js buildFirebaseAuth, a
// boolean in the generated config): only `false` switches Firebase
// Authentication off and the instance's own sessions on
// (functions/sessions). Everything else, a missing config included, keeps
// Firebase. Deployed with false: lspl test (since FA7).

const { AUTH_MODES, authModeOf, requireAuthMode } = require('./authMode');

describe('functions', () => {
  describe('api/http/authMode', () => {
    it('names the two modes', () => {
      expect(AUTH_MODES).toEqual({ FIREBASE: 'firebase', SESSION: 'session' });
      expect(Object.isFrozen(AUTH_MODES)).toBe(true);
    });

    it('uses the instance sessions only for firebaseAuth === false', () => {
      expect(authModeOf({ firebaseAuth: false })).toBe('session');
      expect(authModeOf({ firebaseProjectId: 'lspl-test', centralLogin: {}, firebaseAuth: false })).toBe('session');
    });

    it.each([
      ['true', { firebaseAuth: true }],
      ['missing', {}],
      ['the string "false"', { firebaseAuth: 'false' }],
      ['0', { firebaseAuth: 0 }],
      ['null', { firebaseAuth: null }],
      ['undefined', { firebaseAuth: undefined }],
    ])('keeps Firebase for firebaseAuth %s', (_, config) => {
      expect(authModeOf(config)).toBe('firebase');
    });

    it.each([
      ['no config', undefined],
      ['null', null],
      ['an array', [false]],
      ['a string', 'firebaseAuth: false'],
    ])('keeps Firebase for %s (e.g. a mocked or missing project config)', (_, config) => {
      expect(authModeOf(config)).toBe('firebase');
    });

    it.each(['firebase', 'session'])('requireAuthMode passes %s on', (mode) => {
      expect(requireAuthMode(mode, 'appAuth')).toBe(mode);
    });

    it.each([
      ['missing', undefined],
      ['another value', 'Firebase'],
      ['a boolean', false],
    ])('requireAuthMode fails loudly for a mode %s', (_, mode) => {
      expect(() => requireAuthMode(mode, 'appAuth')).toThrow("appAuth needs authMode ('firebase' or 'session')");
    });

    it('keeps Firebase for the config of a project whose file is missing (DISABLED)', () => {
      jest.isolateModules(() => {
        const { loadProjectConfig } = require('../../projectConfig');
        const disabled = loadProjectConfig({ file: '/nonexistent/project-config.generated.json', env: {} });
        expect(authModeOf(disabled)).toBe('firebase');
      });
    });

    describe('configuredAuthMode: one decision for the exports and the handlers (FA4)', () => {
      const modeWith = (projectConfig) => {
        let mode;
        jest.isolateModules(() => {
          jest.doMock('../../projectConfig', () => projectConfig);
          mode = require('./authMode').configuredAuthMode();
        });
        jest.dontMock('../../projectConfig');
        return mode;
      };
      const SESSION_CONFIG = { firebaseProjectId: 'lspl-test', firebaseAuth: false };
      const DISABLED = { reportApiEnabled: false, movementDetectionEnabled: false, firebaseAuth: true };

      it('is session where the generated file says false, though the config is not for this project', () => {
        expect(modeWith({
          readDeployedFeatures: () => ({ movementDetectionEnabled: false, firebaseAuth: false }),
          loadProjectConfig: () => DISABLED,
        })).toBe('session');
      });

      it('is session where the project config says false', () => {
        expect(modeWith({
          readDeployedFeatures: () => ({ movementDetectionEnabled: false }),
          loadProjectConfig: () => SESSION_CONFIG,
        })).toBe('session');
      });

      it('is firebase where neither says false', () => {
        expect(modeWith({
          readDeployedFeatures: () => ({ movementDetectionEnabled: true }),
          loadProjectConfig: () => ({ firebaseProjectId: 'lszt-prod' }),
        })).toBe('firebase');
      });

      it.each([
        ['loadProjectConfig alone', { loadProjectConfig: () => SESSION_CONFIG }, 'session'],
        ['readDeployedFeatures alone', { readDeployedFeatures: () => ({ firebaseAuth: false }) }, 'session'],
        ['neither', {}, 'firebase'],
      ])('takes a mock of the project config with %s', (_, projectConfig, mode) => {
        expect(modeWith(projectConfig)).toBe(mode);
      });
    });
  });
});
