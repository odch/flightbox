// FA5: the sign-in commands of cypress/support/commands.js hand the app's
// bridge (window.firebase, src/util/firebase.ts) what the build's mode
// signs in with: the test e-mail sign-in (createTestEmailToken) answers a
// custom token ({token}) in Firebase mode and a personal session
// ({sessionToken, expiresAt, absoluteExpiresAt, kind}) in session mode
// (firebaseAuth: false, FA4). The commands run here with a fake Cypress
// that runs each step at once; the Cypress runs of both modes are FA6.

const CUSTOM_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJ0ZXN0In0.c2ln';
const SESSION_TOKEN = 'cYpReSsSeSsIoNtOkEn0123456789abcdefghijklm';

function loadCommands(answer) {
  const commands = {};
  const win = {
    firebase: {
      authenticate: jest.fn(() => Promise.resolve()),
      unauth: jest.fn(() => Promise.resolve()),
    },
  };
  const chain = value => ({ then: (...args) => chain(args[args.length - 1](value)) });
  global.Cypress = {
    Commands: { add: (name, fn) => { commands[name] = fn; } },
    expose: () => undefined,
    env: () => undefined,
    log: () => undefined,
  };
  global.cy = {
    request: jest.fn(() => chain({ status: 200, body: answer })),
    window: () => chain(win),
  };
  jest.isolateModules(() => {
    require('../cypress/support/commands');
  });
  return { commands, win };
}

describe('cypress/support/commands', () => {
  afterEach(() => {
    delete global.Cypress;
    delete global.cy;
  });

  it('signs the test e-mail in with its custom token in Firebase mode', () => {
    const { commands, win } = loadCommands({ token: CUSTOM_TOKEN });

    commands.loginEmail();

    expect(win.firebase.authenticate).toHaveBeenCalledWith(CUSTOM_TOKEN);
  });

  it('signs the test e-mail in with its session in session mode', () => {
    const { commands, win } = loadCommands({
      sessionToken: SESSION_TOKEN,
      expiresAt: 1800000000000,
      absoluteExpiresAt: 1802000000000,
      kind: 'personal',
    });

    commands.loginEmail();

    expect(win.firebase.authenticate).toHaveBeenCalledTimes(1);
    expect(win.firebase.authenticate.mock.calls[0][0]).toBe(SESSION_TOKEN);
    // a personal session, as the test address is a pilot's
    expect(win.firebase.authenticate.mock.calls[0][1]).toBeFalsy();
  });

  it('signs out through the bridge in either mode', () => {
    const { commands, win } = loadCommands({});

    commands.logout();

    expect(win.firebase.unauth).toHaveBeenCalled();
  });
});
