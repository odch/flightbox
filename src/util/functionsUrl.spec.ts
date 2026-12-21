// FA6: every URL of the Cloud Functions the app calls comes from one
// helper (./functionsUrl.ts) and the build constant __FUNCTIONS_ORIGIN__
// (webpack.config.js, buildFunctionsOrigin of
// tasks/generateServerConfig.js): by default exactly today's
// https://europe-west1-<project>.cloudfunctions.net, for the session run
// of Cypress the functions emulator (a demo-* project on 127.0.0.1).
//
// The constants are read when a URL is built, not when the module loads,
// as the specs set them in beforeEach. Without __FUNCTIONS_ORIGIN__
// (specs; webpack always defines it, test/functionsOrigin.spec.js) the
// default of __FIREBASE_PROJECT_ID__ applies; without either the helper
// fails instead of building a URL of nothing.
import {functionsOrigin, functionsUrl} from './functionsUrl';
import {appApiRequest} from './appApi';

const EMULATOR = 'http://127.0.0.1:5001/demo-cypress-sessions/europe-west1';

describe('util', () => {
  describe('functionsUrl', () => {
    afterEach(() => {
      delete (global as any).__FUNCTIONS_ORIGIN__;
      delete (global as any).__FIREBASE_PROJECT_ID__;
    });

    describe('with the origin of the build', () => {
      beforeEach(() => {
        (global as any).__FUNCTIONS_ORIGIN__ = EMULATOR;
        (global as any).__FIREBASE_PROJECT_ID__ = 'demo-cypress-sessions';
      });

      it('answers the origin', () => {
        expect(functionsOrigin()).toBe(EMULATOR);
      });

      it('puts a function and its path behind the origin', () => {
        expect(functionsUrl('auth')).toBe(`${EMULATOR}/auth`);
        expect(functionsUrl('api/app/movements/departures')).toBe(`${EMULATOR}/api/app/movements/departures`);
      });

      it('takes a path with a leading slash the same way', () => {
        expect(functionsUrl('/api/auth/central')).toBe(`${EMULATOR}/api/auth/central`);
      });

      it('keeps the query of the path', () => {
        expect(functionsUrl('api/reports/airstat?year=2026&month=6'))
          .toBe(`${EMULATOR}/api/reports/airstat?year=2026&month=6`);
      });

      it('wins over the default of the project', () => {
        (global as any).__FIREBASE_PROJECT_ID__ = 'lszt-test';

        expect(functionsUrl('auth')).toBe(`${EMULATOR}/auth`);
      });

      it('sends the requests of the app API there', async () => {
        (global as any).fetch = jest.fn().mockResolvedValue({
          ok: true, status: 200, json: () => Promise.resolve({messages: []}),
        });

        await appApiRequest('GET', 'messages', 'a-bearer-token');

        expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(`${EMULATOR}/api/messages`);
      });
    });

    describe('without the origin of the build (specs)', () => {
      it('is today\'s origin of the project in europe-west1', () => {
        (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';

        expect(functionsOrigin()).toBe('https://europe-west1-test-project.cloudfunctions.net');
        expect(functionsUrl('api/messages')).toBe('https://europe-west1-test-project.cloudfunctions.net/api/messages');
      });

      it('follows a change of the project between calls', () => {
        (global as any).__FIREBASE_PROJECT_ID__ = 'lsze-test';
        expect(functionsUrl('auth')).toBe('https://europe-west1-lsze-test.cloudfunctions.net/auth');

        (global as any).__FIREBASE_PROJECT_ID__ = 'lspl-test';
        expect(functionsUrl('auth')).toBe('https://europe-west1-lspl-test.cloudfunctions.net/auth');
      });

      it('fails loudly without a project either', () => {
        expect(() => functionsOrigin()).toThrow(/functions origin|__FUNCTIONS_ORIGIN__|project/i);
        expect(() => functionsUrl('auth')).toThrow();
      });
    });

    it('refuses an empty path', () => {
      (global as any).__FUNCTIONS_ORIGIN__ = EMULATOR;

      expect(() => functionsUrl('')).toThrow();
      expect(() => functionsUrl('/')).toThrow();
    });
  });
});
