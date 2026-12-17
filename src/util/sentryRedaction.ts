import type { Breadcrumb, ErrorEvent } from '@sentry/react';

// A status link lets whoever holds it see and withdraw a PPR request
// (#/ppr/status/<key>/<token>). Sentry keeps the fragment of URLs in events
// and breadcrumbs (urlQueryParams: false covers the query only), so the key
// and the token are cut out before they leave the browser. The status
// page's API calls (/ppr/status/<key>[/withdraw]) are cut the same way.
const PPR_STATUS_PATH = /(\/ppr\/status\/)[^\s?#"'<>]*/gi;

// The pilot app's sign-in and profile tokens
// (#signInToken=<jwt>&profileToken=<jwt>, util/centralSignIn) are taken
// from the URL before Sentry starts; cut out all the same, should they show
// up anywhere.
const LINK_TOKENS = /((?:signInToken|profileToken)=)[^\s&#"'<>]*/gi;

// The admin's changes of the read access list name the login's address in
// the path of the app API (PUT and DELETE settings/read-access/<address>,
// modules/settings/readAccess/remote.ts). It is cut out of fetch
// breadcrumbs and of any message that names the path, which an error's
// message does without a leading slash ('Failed to DELETE settings/...:
// 404'). The address is sent encoded, so a colon ends it.
const READ_ACCESS_PATH = /(\bsettings\/read-access\/)[^\s?#"'<>:]*/gi;

// A registration ties a person to an aircraft (a private aircraft names its
// owner through the public register), so the own aircraft's registration
// in the path of the app API (PUT and DELETE
// users/me/profile/aircrafts/<registration>, modules/profile/remote.ts) is
// cut out the same way, also from the message of a failed call
// (AppApiError: 'Failed to PUT users/me/...: 404'). It is sent encoded, so
// a colon ends it.
const OWN_AIRCRAFT_PATH = /(\busers\/me\/profile\/aircrafts\/)[^\s?#"'<>:]*/gi;

export const redactUrlSecrets = (text: string) => text
  .replace(PPR_STATUS_PATH, '$1[Filtered]')
  .replace(LINK_TOKENS, '$1[Filtered]')
  .replace(READ_ACCESS_PATH, '$1[Filtered]')
  .replace(OWN_AIRCRAFT_PATH, '$1[Filtered]');

// A string, or an error as its name and message ('AppApiError: Failed to
// …'), redacted; anything else as it is
const redactScalar = (value: unknown) => {
  if (typeof value === 'string') {
    return redactUrlSecrets(value);
  }
  if (value instanceof Error) {
    return redactUrlSecrets(String(value));
  }
  return value;
};

// Also the elements of a list (one level deep)
const redactValue = (value: unknown) => Array.isArray(value) ? value.map(redactScalar) : redactScalar(value);

// `text` redacted, or undefined when there is nothing to cut out
const changedText = (text: unknown): string | undefined => {
  if (typeof text !== 'string') {
    return undefined;
  }
  const redacted = redactUrlSecrets(text);
  return redacted !== text ? redacted : undefined;
};

// The URL of the page the error happened on, the message of a message
// event and the messages of the exceptions (util/log.ts sends the error
// itself). An event with nothing to cut out is answered as it is.
export function redactEvent(event: ErrorEvent): ErrorEvent {
  let redacted = event;
  const url = changedText(event.request && event.request.url);
  if (url !== undefined) {
    redacted = { ...redacted, request: { ...event.request, url } };
  }
  const message = changedText(event.message);
  if (message !== undefined) {
    redacted = { ...redacted, message };
  }
  const values = event.exception && event.exception.values;
  if (Array.isArray(values) && values.some(value => changedText(value.value) !== undefined)) {
    redacted = {
      ...redacted,
      exception: {
        ...event.exception,
        values: values.map(value => {
          const text = changedText(value.value);
          return text !== undefined ? { ...value, value: text } : value;
        }),
      },
    };
  }
  return redacted;
}

// The URLs of navigations (data.from, data.to) and of API calls (data.url),
// and messages logged to the console. A console breadcrumb keeps only its
// message, which Sentry formats from the arguments: the arguments
// themselves (an error, objects) could hold what the message has cut out.
export function redactBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  const redacted = { ...breadcrumb };
  if (typeof breadcrumb.message === 'string') {
    redacted.message = redactUrlSecrets(breadcrumb.message);
  }
  if (breadcrumb.data) {
    redacted.data = Object.fromEntries(
      Object.entries(breadcrumb.data)
        .filter(([key]) => !(breadcrumb.category === 'console' && key === 'arguments'))
        .map(([key, value]) => [key, redactValue(value)])
    );
  }
  return redacted;
}
