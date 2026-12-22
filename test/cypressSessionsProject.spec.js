/** @jest-environment node */
// FA6: projects/cypress-sessions.json, the project of the second Cypress
// run: the app in session mode (firebaseAuth: false) against the Firebase
// emulators (functions and database) on this machine, hermetic, no
// Google Cloud project, no secret. It extends cypress-testing (the same
// aerodrome, runways, routes and flight types as the specs expect) and
// differs where session mode needs it:
//
// - a demo-* Firebase project (emulator only: the emulators accept it
//   without credentials, and nothing of it exists in Google Cloud);
// - firebaseAuth false, which needs centralLoginOnly, the silent sign-in
//   (centralLogin.webClientId) and so loginForm "email", and
//   passkeysEnabled false;
// - the functions emulator as functionsOrigin (europe-west1) and the
//   database emulator as firebaseDatabaseUrl;
// - only a test environment: no build or deploy of production.
//
// The central login is never reached: its hosts are reserved names that
// do not resolve (RFC 2606/6761), and the silent sign-in starts only on
// the origin of appUrl (src/util/centralSignIn.ts), which is not the
// origin Cypress serves the app from.
const fs = require('fs');
const path = require('path');
const projects = require('../projects');
const {
  buildServerConfigFor,
  buildFirebaseAuth,
  buildCentralLoginOnly,
  buildCentralSignIn,
  buildFunctionsOrigin,
} = require('../tasks/generateServerConfig');

const PROJECT = 'cypress-sessions';
const FILE = path.join(__dirname, '..', 'projects', `${PROJECT}.json`);
const PROJECT_ID = 'demo-cypress-sessions';
// Where Cypress serves the app (cypress.config.js baseUrl, start-server-and-test)
const LOCAL_APP_ORIGINS = ['http://0.0.0.0:8080', 'http://localhost:8080', 'http://127.0.0.1:8080'];
const RESERVED_HOST = /(^|\.)(invalid|test|example|localhost)$/;

const raw = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const merged = () => {
  const { environments, ...conf } = projects.load(PROJECT);
  return { ...conf, ...environments.test };
};

describe('projects/cypress-sessions.json (FA6)', () => {
  it('extends cypress-testing', () => {
    expect(raw().extends).toBe('cypress-testing');
  });

  it('has only a test environment', () => {
    expect(Object.keys(projects.load(PROJECT).environments)).toEqual(['test']);
  });

  it('is an emulator-only demo project', () => {
    expect(merged().firebaseProjectId).toBe(PROJECT_ID);
    expect(PROJECT_ID).toMatch(/^demo-/);
  });

  it('runs in session mode, with the central login alone and no passkeys', () => {
    const conf = merged();

    expect(conf.firebaseAuth).toBe(false);
    expect(conf.centralLoginOnly).toBe(true);
    expect(conf.passkeysEnabled).toBe(false);
    expect(projects.load(PROJECT).loginForm).toBe('email');
    expect(buildFirebaseAuth(PROJECT, 'test', conf)).toBe(false);
    expect(buildCentralLoginOnly(PROJECT, 'test', conf)).toBe(true);
  });

  it('builds a valid server config of session mode for the emulator', () => {
    const config = buildServerConfigFor(PROJECT, 'test');

    expect(config.firebaseProjectId).toBe(PROJECT_ID);
    expect(config.firebaseAuth).toBe(false);
    expect(config.loginForm).toBe('email');
  });

  it('calls the functions emulator in europe-west1', () => {
    expect(merged().functionsOrigin).toBe(`http://127.0.0.1:5001/${PROJECT_ID}/europe-west1`);
    expect(buildFunctionsOrigin(PROJECT, 'test', merged())).toBe(`http://127.0.0.1:5001/${PROJECT_ID}/europe-west1`);
  });

  it('has the database emulator as its database', () => {
    const url = new URL(merged().firebaseDatabaseUrl);

    expect(url.protocol).toBe('http:');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).toBe('9000');
    expect(url.searchParams.get('ns')).toBe(`${PROJECT_ID}-default-rtdb`);
  });

  it('keeps the aerodrome and the movement settings of cypress-testing', () => {
    const base = projects.load('cypress-testing');
    const own = projects.load(PROJECT);

    expect(own.aerodrome).toEqual(base.aerodrome);
    expect(own.enabledFlightTypes).toEqual(base.enabledFlightTypes);
    expect(own.paymentMethods).toEqual(base.paymentMethods);
    expect(own.privacySettings).toBe(base.privacySettings);
    expect(own.title).not.toBe(base.title);
  });

  it('never reaches a real central login, and never starts the silent sign-in in Cypress', () => {
    const conf = merged();
    const signIn = buildCentralSignIn(PROJECT, 'test', conf);

    [conf.centralLogin.issuer, conf.centralLogin.jwksUri, conf.centralLogin.profileUrl]
      .filter(Boolean)
      .forEach(url => expect(new URL(url).hostname).toMatch(RESERVED_HOST));
    expect(LOCAL_APP_ORIGINS).not.toContain(new URL(signIn.redirectUri).origin);
  });

  it('holds no credential of a real project', () => {
    const text = JSON.stringify(raw());

    expect(text).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
    expect(text).not.toMatch(/cloudfunctions\.net|firebasedatabase\.app|firebaseio\.com/);
    // the API key cypress-testing has is not taken over: session mode needs none
    expect(merged().firebaseApiKey === undefined || merged().firebaseApiKey === null).toBe(true);
  });
});
