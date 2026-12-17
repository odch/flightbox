import { redactBreadcrumb, redactEvent, redactUrlSecrets } from './sentryRedaction';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_0123';

describe('util', () => {
  describe('sentryRedaction', () => {
    describe('redactUrlSecrets', () => {
      it('cuts the key and the token out of a status link', () => {
        expect(redactUrlSecrets(`https://lspl-test.web.app/#/ppr/status/-Nabc_123/${TOKEN}`))
          .toBe('https://lspl-test.web.app/#/ppr/status/[Filtered]');
      });

      it('keeps what follows the path', () => {
        expect(redactUrlSecrets(`/#/ppr/status/-Nabc/${TOKEN}?x=1`)).toBe('/#/ppr/status/[Filtered]?x=1');
        expect(redactUrlSecrets(`/#/ppr/status/-Nabc/${TOKEN} failed`)).toBe('/#/ppr/status/[Filtered] failed');
      });

      it('also cuts incomplete links and the API calls of the status page', () => {
        expect(redactUrlSecrets('/#/ppr/status/-Nabc')).toBe('/#/ppr/status/[Filtered]');
        expect(redactUrlSecrets('https://europe-west1-x.cloudfunctions.net/api/ppr/status/-Nabc/withdraw'))
          .toBe('https://europe-west1-x.cloudfunctions.net/api/ppr/status/[Filtered]');
      });

      it('finds every link, in any case', () => {
        expect(redactUrlSecrets(`from /#/PPR/Status/-Nabc/${TOKEN} to /#/ppr/status/-Ndef/${TOKEN}`))
          .toBe('from /#/PPR/Status/[Filtered] to /#/ppr/status/[Filtered]');
      });

      it('cuts the pilot app\'s sign-in token out', () => {
        expect(redactUrlSecrets('https://lsze-test.web.app/?signIn=central#signInToken=eyJh.eyJz.c2ln'))
          .toBe('https://lsze-test.web.app/?signIn=central#signInToken=[Filtered]');
        expect(redactUrlSecrets('from /#SignInToken=eyJh.eyJz.c2ln&x=1 to /#/')).toBe('from /#SignInToken=[Filtered]&x=1 to /#/');
      });

      it('cuts the pilot app\'s profile token out', () => {
        expect(redactUrlSecrets('https://lsze-test.web.app/#signInToken=eyJh.eyJz.c2ln&profileToken=eyJi.eyJ0.c2lo'))
          .toBe('https://lsze-test.web.app/#signInToken=[Filtered]&profileToken=[Filtered]');
        expect(redactUrlSecrets('from /#ProfileToken=eyJi.eyJ0.c2lo to /#/')).toBe('from /#ProfileToken=[Filtered] to /#/');
      });

      // A registration ties a person to an aircraft (a private one names its
      // owner through the public register); the app API has it in the path
      // of PUT and DELETE (modules/profile/remote.ts).
      it('cuts the registration out of the API calls of the own aircraft', () => {
        expect(redactUrlSecrets('https://europe-west1-x.cloudfunctions.net/api/users/me/profile/aircrafts/HBKOF'))
          .toBe('https://europe-west1-x.cloudfunctions.net/api/users/me/profile/aircrafts/[Filtered]');
        expect(redactUrlSecrets('/api/users/me/profile/aircrafts/HB%2FKOF?x=1'))
          .toBe('/api/users/me/profile/aircrafts/[Filtered]?x=1');
      });

      // AppApiError (util/appApi.ts) names the path without a leading slash
      it('cuts the registration out of the message of a failed API call', () => {
        expect(redactUrlSecrets('AppApiError: Failed to PUT users/me/profile/aircrafts/HBKOF: 404'))
          .toBe('AppApiError: Failed to PUT users/me/profile/aircrafts/[Filtered]: 404');
        expect(redactUrlSecrets('Failed to DELETE users/me/profile/aircrafts/D-EABC: 500'))
          .toBe('Failed to DELETE users/me/profile/aircrafts/[Filtered]: 500');
        expect(redactUrlSecrets('Failed to PUT USERS/ME/PROFILE/AIRCRAFTS/HBKOF: 404'))
          .toBe('Failed to PUT USERS/ME/PROFILE/AIRCRAFTS/[Filtered]: 404');
      });

      // The admin's changes of the read access list name the address
      // (modules/settings/readAccess/remote.ts)
      it('cuts the address out of the API calls of the read access list', () => {
        expect(redactUrlSecrets('https://europe-west1-x.cloudfunctions.net/api/settings/read-access/pilot%40example.com'))
          .toBe('https://europe-west1-x.cloudfunctions.net/api/settings/read-access/[Filtered]');
        expect(redactUrlSecrets('Failed to DELETE settings/read-access/pilot@example.com: 404'))
          .toBe('Failed to DELETE settings/read-access/[Filtered]: 404');
      });

      it.each([
        'https://lspl-test.web.app/#/ppr/new',
        '/#/admin?tab=ppr&request=-Nabc',
        '/#/ppr',
        'https://europe-west1-x.cloudfunctions.net/api/users/me/profile',
        'https://europe-west1-x.cloudfunctions.net/api/users/me/profile/aircrafts',
        'Failed to POST users/me/profile/aircrafts: 409',
        'https://europe-west1-x.cloudfunctions.net/api/settings/read-access',
      ])(
        'leaves %s alone',
        url => {
          expect(redactUrlSecrets(url)).toBe(url);
        }
      );
    });

    describe('redactEvent', () => {
      it('redacts the URL of the page', () => {
        const event = {
          type: undefined,
          message: 'TypeError',
          request: { url: `https://lspl-test.web.app/#/ppr/status/-Nabc/${TOKEN}`, headers: { 'User-Agent': 'x' } },
        };

        expect(redactEvent(event)).toEqual({
          ...event,
          request: { url: 'https://lspl-test.web.app/#/ppr/status/[Filtered]', headers: { 'User-Agent': 'x' } },
        });
        expect(event.request.url).toContain(TOKEN);
      });

      // util/log.ts sends the error itself (captureException)
      it('redacts the messages of the exceptions', () => {
        const event = {
          type: undefined,
          exception: {
            values: [
              { type: 'AppApiError', value: 'Failed to DELETE settings/read-access/pilot@example.com: 404', stacktrace: { frames: [] } },
              { type: 'TypeError', value: 'x is undefined' },
              { type: 'Error' },
            ],
          },
        };

        expect(redactEvent(event)).toEqual({
          type: undefined,
          exception: {
            values: [
              { type: 'AppApiError', value: 'Failed to DELETE settings/read-access/[Filtered]: 404', stacktrace: { frames: [] } },
              { type: 'TypeError', value: 'x is undefined' },
              { type: 'Error' },
            ],
          },
        });
        expect(event.exception.values[0].value).toContain('pilot@example.com');
      });

      it('redacts the message of a message event', () => {
        const event = { type: undefined, message: 'Request failed: Failed to DELETE settings/read-access/pilot@example.com: 500' };

        expect(redactEvent(event).message)
          .toBe('Request failed: Failed to DELETE settings/read-access/[Filtered]: 500');
      });

      it('leaves an event without a URL as it is', () => {
        const event = { type: undefined, message: 'TypeError' };
        expect(redactEvent(event)).toBe(event);
      });
    });

    describe('redactBreadcrumb', () => {
      it('redacts the URLs of a navigation', () => {
        const breadcrumb = {
          category: 'navigation',
          data: { from: '/#/ppr/guest', to: `/#/ppr/status/-Nabc/${TOKEN}` },
        };

        expect(redactBreadcrumb(breadcrumb)).toEqual({
          category: 'navigation',
          data: { from: '/#/ppr/guest', to: '/#/ppr/status/[Filtered]' },
        });
        expect(breadcrumb.data.to).toContain(TOKEN);
      });

      it('redacts the URL of an API call and keeps its other data', () => {
        const breadcrumb = {
          category: 'fetch',
          data: { method: 'POST', status_code: 404, url: 'https://x.cloudfunctions.net/api/ppr/status/-Nabc' },
        };

        expect(redactBreadcrumb(breadcrumb).data).toEqual({
          method: 'POST',
          status_code: 404,
          url: 'https://x.cloudfunctions.net/api/ppr/status/[Filtered]',
        });
      });

      it('redacts a message', () => {
        const breadcrumb = { category: 'console', message: `No route for /ppr/status/-Nabc/${TOKEN}/x` };
        expect(redactBreadcrumb(breadcrumb).message).toBe('No route for /ppr/status/[Filtered]');
      });

      it.each([
        ['an aircraft', 'PUT', 'https://x.cloudfunctions.net/api/users/me/profile/aircrafts/HBKOF',
          'https://x.cloudfunctions.net/api/users/me/profile/aircrafts/[Filtered]'],
        ['a login with read access', 'DELETE', 'https://x.cloudfunctions.net/api/settings/read-access/pilot%40example.com',
          'https://x.cloudfunctions.net/api/settings/read-access/[Filtered]'],
      ])('redacts the URL of an API call of %s', (_, method, url, redacted) => {
        const breadcrumb = { category: 'fetch', type: 'http', data: { method, status_code: 404, url } };

        expect(redactBreadcrumb(breadcrumb)).toEqual({
          category: 'fetch',
          type: 'http',
          data: { method, status_code: 404, url: redacted },
        });
      });

      // The sagas log a failed request with console.error(message, error):
      // Sentry keeps the arguments themselves next to the message it
      // formats from them, the error (with its message) included.
      it('redacts a console message and keeps no raw arguments', () => {
        class AppApiError extends Error {
          readonly status = 404;
        }
        const error = new AppApiError('Failed to DELETE settings/read-access/pilot@example.com: 404');
        const breadcrumb = {
          category: 'console',
          level: 'error' as const,
          message: `Failed to change the logins with read access Error: ${error.message}`,
          data: {
            arguments: ['Failed to change the logins with read access', error, { url: '/settings/read-access/other@example.com' }],
            logger: 'console',
          },
        };

        const redacted = redactBreadcrumb(breadcrumb);

        expect(redacted.message)
          .toBe('Failed to change the logins with read access Error: Failed to DELETE settings/read-access/[Filtered]: 404');
        expect(redacted.data).toEqual({ logger: 'console' });
        expect(JSON.stringify(redacted)).not.toMatch(/pilot@example|other@example/);
        expect(breadcrumb.data.arguments[1]).toBe(error);
      });

      it('redacts the strings and errors in a list of data', () => {
        const breadcrumb = {
          category: 'custom',
          data: { paths: ['/settings/read-access/pilot@example.com', new Error('Failed to PUT settings/read-access/other@example.com: 404'), 7] },
        };

        expect(redactBreadcrumb(breadcrumb).data).toEqual({
          paths: ['/settings/read-access/[Filtered]', 'Error: Failed to PUT settings/read-access/[Filtered]: 404', 7],
        });
      });

      it('keeps a breadcrumb without a message or data', () => {
        expect(redactBreadcrumb({ category: 'ui.click' })).toEqual({ category: 'ui.click' });
      });
    });
  });
});
