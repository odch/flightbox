// What a pilot sees who saved name, phone and aircraft at one aerodrome and
// opens Flightbox at another one: they are there, and «Profil» opens the
// pilot app's profile. Also when they saved them while the page here was
// open. And what they see when that does not work: the profile page here,
// as ever, whose form is never taken away from under them.
//
// Run with the app's real routes, profile page, sagas and requests, from
// the opening of the page on (test/pilotBrowser.js); only the other pages
// and the frame of the profile page are stand-ins.

import React from 'react';
import {isInaccessible} from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import {
  createPilotBrowser,
  respond,
  APP_PROFILE,
  LOGIN,
  NOW,
  SYNCED_AT,
  PILOT,
  PILOT_APP_PROFILE,
  DISCOVERY,
  PROFILE,
  SAVE,
  TAKE_OVER,
} from '../../test/pilotBrowser';

const mockBrowser: any = createPilotBrowser();
const browser = mockBrowser;

const mockPage = (text: string) => ({__esModule: true, default: () => <div>{text}</div>});

jest.mock('firebase/app', () => mockBrowser.firebaseApp);
jest.mock('firebase/auth', () => mockBrowser.firebaseAuth);
jest.mock('@sentry/react', () => mockBrowser.sentry);
jest.mock('../i18n', () => ({language: 'de', changeLanguage: jest.fn()}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key}),
  withTranslation: () => (Component: any) => Component,
  Trans: ({i18nKey}: {i18nKey: string}) => <>{i18nKey}</>,
}));
jest.mock('./StartPageContainer', () => {
  const {Link} = require('react-router-dom');
  return {__esModule: true, default: () => <div>start-page <Link to="/profile" data-cy="profile">Profil</Link></div>};
});
jest.mock('./LoginPageContainer', () => mockPage('login-page'));
jest.mock('./CentralSignInConfirmationContainer', () => mockPage('central-sign-in-confirmation'));
jest.mock('./MessagePageContainer', () => mockPage('message-page'));
jest.mock('./DeparturePageContainer', () => mockPage('departure-page'));
jest.mock('./HelpPageContainer', () => mockPage('help-page'));
jest.mock('./MovementsPageContainer', () => mockPage('movements-page'));
jest.mock('./AdminPageContainer', () => mockPage('admin-page'));
jest.mock('./ArrivalPageContainer', () => mockPage('arrival-page'));
jest.mock('./ArrivalPaymentPageContainer', () => mockPage('arrival-payment-page'));
jest.mock('./AerodromeStatusPageContainer', () => mockPage('aerodrome-status-page'));
jest.mock('./PprRequestPageContainer', () => mockPage('ppr-request-page'));
jest.mock('./PprStatusListContainer', () => mockPage('ppr-status-list'));
jest.mock('./PprGuestRequestPageContainer', () => mockPage('ppr-guest-request-page'));
jest.mock('./PprStatusPageContainer', () => mockPage('ppr-status-page'));
jest.mock('../components/PprAllRequestsPage', () => mockPage('ppr-all-requests-page'));
jest.mock('../components/MaterialIcon', () => ({__esModule: true, default: () => null}));
jest.mock('../components/VerticalHeaderLayout', () => ({__esModule: true, default: ({children}: any) => <>{children}</>}));
jest.mock('../components/ProfilePage/AircraftList', () => mockPage('aircraft-list'));

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const ASKED_KEY = 'flightbox_centralProfile_asked';

const element = <T extends HTMLElement>(name: string) => document.querySelector<T>(`[data-cy="${name}"]`);

// What the pilot sees now
const shown = () => {
  if (element('profile-save')) {
    return 'form';
  }
  const text = document.body.textContent || '';
  return ['common.loading', 'profile.loading', 'start-page', 'login-page', 'departure-page']
    .find(page => text.includes(page)) || text;
};

// What the pilot saw since the page was opened, in order: also what only
// flashed up
let seen: string[];
const observer = new MutationObserver(() => {
  const now = shown();
  if (now !== seen[seen.length - 1]) {
    seen.push(now);
  }
});

// The app as src/app.tsx draws it
const draw = ({store, history}: any) => {
  const {createRoot} = require('react-dom/client');
  const {flushSync} = require('react-dom');
  const {Provider} = require('react-redux');
  const {unstable_HistoryRouter: HistoryRouter} = require('react-router-dom');
  const {ThemeProvider} = require('styled-components');
  const App = require('./AppContainer').default;
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root.render(
    <Provider store={store}>
      <ThemeProvider theme={{colors: {main: '#003863', background: '#fafafa', danger: '#e00f00'}}}>
        <HistoryRouter history={history}>
          <App/>
        </HistoryRouter>
      </ThemeProvider>
    </Provider>
  ));
  return () => {
    root.unmount();
    document.body.innerHTML = '';
  };
};

const open = async (path = '/#/') => {
  browser.close();
  seen = [];
  const page = browser.open(path, draw);
  await browser.settle();
  return page;
};

const comeBack = (answer = {}) => open(browser.comeBack(answer));

const click = async (name: string) => {
  element(name)!.click();
  await browser.settle();
};

const goBack = async () => {
  window.history.back();
  await browser.settle();
};

const field = (name: string) => element<HTMLInputElement>(name)!;

const type = async (name: string, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(name), value);
  field(name).dispatchEvent(new Event('input', {bubbles: true}));
  await browser.settle();
};

// The pilot's keys, in place of the whole text of a field. Unlike type(),
// they change nothing in a field that is locked.
const write = async (name: string, text: string) => {
  const {length} = field(name).value;
  await userEvent.setup({delay: null})
    .type(field(name), text, {initialSelectionStart: 0, initialSelectionEnd: length});
  await browser.settle();
};

// What the pilot sees behind the text of a field: its own colour, or what
// shines through
const backgroundOf = (name: string) => {
  const colours: string[] = [];
  for (let node: Element | null = field(name); node; node = node.parentElement) {
    colours.push(getComputedStyle(node).backgroundColor);
  }
  return colours.find(colour => colour && colour !== 'transparent' && colour !== 'rgba(0, 0, 0, 0)');
};

// The start asked three times today already: only «Profil» may ask
const askedAtStart = () =>
  localStorage.setItem(ASKED_KEY, JSON.stringify([NOW - 3 * HOUR, NOW - 2 * HOUR, NOW - HOUR]));

const expectNotAsked = () => {
  expect(browser.routes()).toEqual([]);
  expect(browser.left).toEqual([]);
};

const expectLeftForLogin = (count = 1) => {
  expect(browser.left).toHaveLength(count);
  const {how, url} = browser.left[count - 1];
  expect(how).toBe('replace');
  expect(url.origin + url.pathname).toBe(`${LOGIN}/oidc/auth`);
  expect(url.searchParams.get('prompt')).toBe('none');
};

describe('the pilot app\'s profile, as the pilot sees it', () => {
  beforeEach(() => {
    browser.setUp();
    window.scrollTo = jest.fn();
    browser.signedInAs(PILOT);
    seen = [];
    observer.observe(document.body, {childList: true, subtree: true, characterData: true});
  });

  afterEach(() => {
    const leaks = browser.leaks();
    jest.restoreAllMocks();
    browser.tearDown();
    observer.disconnect();
    expect(leaks).toEqual([]);
    expect(browser.restarts).toBe(0);
  });

  it('is there when the page opens, and «Profil» opens it in the pilot app', async () => {
    await open();
    await browser.wait(MINUTE);
    expect(seen).toEqual(['common.loading']);
    expectLeftForLogin();

    const page = await comeBack();
    expect(seen).toEqual(['common.loading', 'start-page']);
    expect(page.profile()).toEqual({...PILOT_APP_PROFILE, centralProfileSyncedAt: SYNCED_AT});

    await click('profile');
    await browser.wait(MINUTE);
    expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading']);
    expect(browser.left).toHaveLength(2);
    expect(browser.left[1].how).toBe('replace');
    expect(browser.left[1].url.href).toBe(APP_PROFILE);
    expect(browser.log).toEqual([]);
  });

  it('is fetched by «Profil» when the pilot saved it elsewhere while the page was open', async () => {
    // Nowhere a profile yet
    browser.login.profile = null;
    await open();
    await comeBack();
    expect(seen).toEqual(['common.loading', 'start-page']);

    await browser.wait(2 * HOUR);
    expect(browser.requestsTo(DISCOVERY)).toHaveLength(1);
    browser.login.profile = PILOT_APP_PROFILE;
    await click('profile');
    await browser.wait(MINUTE);
    expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading']);
    expectLeftForLogin(2);

    await comeBack();
    expect(window.location.hash).toBe('#/profile');
    await browser.wait(MINUTE);
    expect(seen).toEqual(['common.loading', 'profile.loading']);
    expect(browser.requestsTo(TAKE_OVER)).toHaveLength(2);
    expect(browser.left).toHaveLength(3);
    expect(browser.left[2].how).toBe('replace');
    expect(browser.left[2].url.href).toBe(APP_PROFILE);
  });

  describe('«Profil» while the login is asked', () => {
    beforeEach(askedAtStart);

    it('shows no form before it knows that the page stays', async () => {
      const release = browser.hold(DISCOVERY);
      await open();
      expect(seen).toEqual(['common.loading', 'start-page']);
      expectNotAsked();

      await click('profile');
      await browser.wait(9000);
      expect(browser.requestsTo(DISCOVERY)).toHaveLength(1);
      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading']);

      release();
      await browser.wait(MINUTE);
      expectLeftForLogin();
      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading']);
    });

    it.each([
      ['answers an error', () => respond(503, {})],
      ['cannot be reached', () => { throw new TypeError('Failed to fetch'); }],
    ])('shows the form at once when the login %s', async (_, answer) => {
      browser.answers[DISCOVERY] = answer;
      await open();
      await click('profile');

      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading', 'form']);
      await browser.wait(5 * MINUTE);
      expect(browser.routes()).toEqual([DISCOVERY]);
      expect(browser.left).toEqual([]);
      expect(shown()).toBe('form');
    });

    it('shows the form after 10 seconds without an answer, and leaves it to the pilot', async () => {
      const release = browser.hold(DISCOVERY);
      await open();
      await click('profile');
      await browser.wait(9900);
      expect(shown()).toBe('profile.loading');
      await browser.wait(100);
      expect(shown()).toBe('form');

      await type('firstname', 'Erik');
      release();
      await browser.wait(MINUTE);
      expect(browser.left).toEqual([]);
      expect(field('firstname').value).toBe('Erik');
    });

    it.each([
      ['the browser keeps nothing', () => {
        jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        });
      }],
      ['the request cannot be made', () => {
        (window.crypto as any).subtle.digest = async () => { throw new Error('OperationError'); };
      }],
    ])('shows the form when %s', async (_, prepare) => {
      await open();
      prepare();
      await click('profile');
      await browser.wait(MINUTE);

      expect(shown()).toBe('form');
      expect(browser.left).toEqual([]);
    });

    it('leaves the pilot alone who went on to another page meanwhile', async () => {
      const release = browser.hold(DISCOVERY);
      await open();
      await click('profile');
      await goBack();
      expect(browser.requestsTo(DISCOVERY)).toHaveLength(1);
      expect(shown()).toBe('start-page');

      release();
      await browser.wait(MINUTE);
      expect(browser.left).toEqual([]);
      expect(shown()).toBe('start-page');
    });

    // Within the minute the second one does not ask: the pilot types
    // already when the login answers the first one.
    it('leaves the form alone that the pilot opened meanwhile, with what they typed', async () => {
      const release = browser.hold(DISCOVERY);
      await open();
      await click('profile');
      await browser.wait(2000);
      await goBack();
      await click('profile');
      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading', 'start-page', 'form']);

      await type('firstname', 'Erik');
      release();
      await browser.wait(MINUTE);
      expect(browser.requestsTo(DISCOVERY)).toHaveLength(1);
      expect(browser.left).toEqual([]);
      expect(field('firstname').value).toBe('Erik');
    });

    it('waits for the profile first, when it is opened that early', async () => {
      const release = browser.hold(PROFILE);
      await open();
      await click('profile');
      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading']);
      expectNotAsked();

      release();
      await browser.wait(MINUTE);
      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading']);
      expect(browser.routes()).toEqual([DISCOVERY]);
      expectLeftForLogin();
    });
  });

  describe('«Profil» asks', () => {
    beforeEach(() => {
      askedAtStart();
      browser.answers[DISCOVERY] = () => respond(503, {});
    });

    it('each time the pilot opens it, more than a minute later, however often that day', async () => {
      await open();
      for (let opening = 1; opening <= 3; opening += 1) {
        await click('profile');
        expect(shown()).toBe('form');
        expect(browser.requestsTo(DISCOVERY)).toHaveLength(opening);
        await goBack();
        await browser.wait(MINUTE);
      }
      expect(seen.slice(-3)).toEqual(['profile.loading', 'form', 'start-page']);
    });

    it('not again within a minute: the form is there at once', async () => {
      await open();
      await click('profile');
      await goBack();
      await browser.wait(50 * 1000);
      await click('profile');

      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading', 'form', 'start-page', 'form']);
      expect(browser.requestsTo(DISCOVERY)).toHaveLength(1);
    });

    it('not on back and forward', async () => {
      await open();
      await click('profile');
      await goBack();
      await browser.wait(5 * MINUTE);
      window.history.forward();
      await browser.settle();

      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading', 'form', 'start-page', 'form']);
      expect(browser.requestsTo(DISCOVERY)).toHaveLength(1);
    });

    it('not when the app leads there itself, in place of another page', async () => {
      const page = await open();
      page.history.replace('/profile');
      await browser.settle();
      await browser.wait(5 * MINUTE);
      expect(seen).toEqual(['common.loading', 'start-page', 'form']);
      expectNotAsked();
    });

    it('not as the first page: reloaded, or opened from a bookmark', async () => {
      await open('/#/profile');
      await browser.wait(5 * MINUTE);
      expect(seen).toEqual(['common.loading', 'form']);
      expectNotAsked();
    });

    it('not once the form was shown, whatever the pilot saves', async () => {
      (global as any).__CONF__.memberManagement = true;
      browser.profile = {firstname: 'Erik', memberNr: '42'};
      await open();
      await click('profile');
      expect(seen).toEqual(['common.loading', 'start-page', 'form']);

      // Empty again
      await type('firstname', '');
      await click('profile-save');
      expect(browser.requestsTo(SAVE)).toHaveLength(1);
      expect(browser.profile).toEqual({memberNr: '42'});
      await browser.wait(5 * MINUTE);
      expect(browser.routes()).toEqual([SAVE]);

      // One that counts for nothing
      await type('memberNr', '43');
      await click('profile-save');
      expect(browser.requestsTo(SAVE)).toHaveLength(2);
      await browser.wait(5 * MINUTE);
      expect(browser.routes()).toEqual([SAVE, SAVE]);
      expect(browser.left).toEqual([]);
      expect(seen).toEqual(['common.loading', 'start-page', 'form']);
    });

    it('once per opening, also when the profile saved then counts for nothing', async () => {
      (global as any).__CONF__.memberManagement = true;
      await open();
      await click('profile');
      await browser.wait(5 * MINUTE);
      await type('memberNr', '42');
      await click('profile-save');
      await browser.wait(5 * MINUTE);

      expect(browser.routes()).toEqual([DISCOVERY, SAVE]);
      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading', 'form']);
    });
  });

  // Nobody is signed in at the login: the page the login sends the browser
  // back to is «Profil» itself.
  it.each([
    ['nobody is signed in at the login', () => { browser.login.account = null; }],
    ['the pilot app has no profile either', () => { browser.login.profile = null; }],
    ['the function fails', () => { browser.answers[TAKE_OVER] = () => respond(500, {}); }],
  ])('«Profil» shows the form after the login sent the pilot back, without asking again: %s', async (_, prepare) => {
    askedAtStart();
    prepare();
    await open();
    await click('profile');
    expectLeftForLogin();

    await comeBack({after: 2 * MINUTE});
    expect(window.location.hash).toBe('#/profile');
    expect(seen).toEqual(['common.loading', 'form']);
    await browser.wait(5 * MINUTE);
    expect(seen).toEqual(['common.loading', 'form']);
    expect(browser.requestsTo(DISCOVERY)).toHaveLength(1);
    expect(browser.left).toHaveLength(1);
  });

  describe('«Profil» as before, at once', () => {
    beforeEach(askedAtStart);

    const expectForm = async () => {
      await open();
      await click('profile');
      await browser.wait(MINUTE);
      expect(seen).toEqual(['common.loading', 'start-page', 'form']);
      expectNotAsked();
    };

    it.each([
      ['first and last name', {firstname: 'Erik', lastname: 'Meier'}],
      ['a first name alone', {firstname: 'Erik'}],
      ['a phone alone', {phone: '+41 79 000 00 00'}],
      ['an aircraft alone', {aircrafts: [{immatriculation: 'HBABC'}]}],
    ])('for a profile with %s', async (_, profile) => {
      browser.profile = profile;
      await expectForm();
    });

    it('for the pilot app\'s profile: opens it there', async () => {
      browser.profile = {...PILOT_APP_PROFILE, centralProfileSyncedAt: SYNCED_AT};
      await open();
      await click('profile');
      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading']);
      expect(browser.routes()).toEqual([]);
      expect(browser.left.map(({how, url}: any) => [how, url.href])).toEqual([['replace', APP_PROFILE]]);
    });

    // The function would refuse
    it('in a session whose address is not verified', async () => {
      browser.signedInAs({...PILOT, emailVerified: false});
      await expectForm();
    });

    it('where the instance takes no profile over', async () => {
      browser.profileUrl = null;
      await expectForm();
    });

    it('offline', async () => {
      jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
      await expectForm();
    });

    it.each(['guest', 'kiosk'])('for the %s, who has none: the start page', async uid => {
      browser.signedInAs({uid});
      await open();
      await click('profile');
      expect(shown()).toBe('start-page');
      expectNotAsked();
      expect(browser.requestsTo(PROFILE)).toEqual([]);
    });
  });

  // The profile here has the address the pilot signs in with, as the pilot
  // app's has (functions/account): one entered here would get lost when
  // that profile takes the place of this one.
  describe('the e-mail address in «Profil»', () => {
    const SAVED = {firstname: 'Erik', lastname: 'Meier', phone: '+41 79 000 00 00'};

    beforeEach(() => {
      askedAtStart();
      browser.profile = {...SAVED, email: PILOT.email};
    });

    it.each([
      ['with a name and a phone', SAVED],
      ['who saved nothing yet', {}],
    ])('is shown to a pilot %s, whose keys do not change it', async (_, saved) => {
      browser.profile = {...saved, email: PILOT.email};
      await open('/#/profile');
      expect(field('email').value).toBe(PILOT.email);

      await write('email', 'erik@example.org');
      expect(field('email').value).toBe(PILOT.email);
      expect(field('email').readOnly).toBe(true);
      expect(element('profile-save')).toBeDisabled();
    });

    it('is locked too while it is not verified', async () => {
      browser.signedInAs({...PILOT, emailVerified: false});
      await open('/#/profile');
      await write('email', 'erik@example.org');

      expect(field('email').value).toBe(PILOT.email);
      expect(field('email').readOnly).toBe(true);
    });

    it('can still be focused, and read by a screen reader', async () => {
      await open('/#/profile');
      field('email').focus();

      expect(field('email')).toBeEnabled();
      expect(field('email')).toHaveFocus();
      expect(field('email').tabIndex).toBeGreaterThanOrEqual(0);
      expect(isInaccessible(field('email'))).toBe(false);
    });

    it('looks locked: its background is not the one of the fields around it', async () => {
      await open('/#/profile');
      const around = ['lastname', 'firstname', 'phone'].map(backgroundOf);

      expect(new Set(around).size).toBe(1);
      expect(around).not.toContain(backgroundOf('email'));
    });

    // Without a profile here the function answers it alone
    it('alone is nothing the pilot saved: the pilot app\'s profile is asked for as ever', async () => {
      browser.profile = {email: PILOT.email};
      await open();
      await click('profile');
      await browser.wait(MINUTE);

      expectLeftForLogin();
      expect(seen).toEqual(['common.loading', 'start-page', 'profile.loading']);
    });

    it.each([
      ['last name', 'lastname', 'Muster'],
      ['first name', 'firstname', 'Erika'],
      ['phone', 'phone', '+41 79 765 43 21'],
    ])('does not keep the pilot from saving another %s', async (_, name, value) => {
      await open('/#/profile');
      expect(element('profile-save')).toBeDisabled();
      await write(name, value);
      expect(element('profile-save')).toBeEnabled();
      await click('profile-save');

      expect(browser.profile).toMatchObject({...SAVED, [name]: value});
      expect(field(name).value).toBe(value);
      expect(element('profile-save')).toBeDisabled();
    });

    it.each([
      ['at an instance that takes no profile over', () => { browser.profileUrl = null; }],
      ['at an instance without a central sign-in', () => { browser.centralSignIn = false; }],
      // The function answers and stores the profile's address for these two
      ['in a session without an address', () => { browser.signedInAs({uid: 'foo-uid'}); }],
      ['in a session whose address is blank', () => { browser.signedInAs({uid: 'foo-uid', email: ' '}); }],
    ])('is as ever the pilot\'s to change %s', async (_, prepare) => {
      prepare();
      browser.profile = {...SAVED, email: 'erik@example.org'};
      await open('/#/profile');
      expect(field('email').value).toBe('erik@example.org');
      expect(backgroundOf('email')).toBe(backgroundOf('lastname'));

      await write('email', 'meier@example.org');
      await click('profile-save');
      expect(browser.profile).toEqual({...SAVED, email: 'meier@example.org'});
      expect(field('email').value).toBe('meier@example.org');
    });
  });
});
