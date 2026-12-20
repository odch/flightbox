/**
 * @jest-environment node
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { authOverrideFor } = require('./authOverride');

// Signed in with an e-mail code
const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false };
const PILOT_AUTH = { uid: 'pilot-uid', token: { email: 'pilot@example.com', email_verified: true } };

describe('test/rules/authOverride', () => {
  describe('authOverrideFor', () => {
    it.each([
      ['a pilot', PILOT, PILOT_AUTH],
      ['an admin', { uid: 'admin-uid', email: 'admin@example.com', emailVerified: true, isAdmin: true },
        { uid: 'admin-uid', token: { email: 'admin@example.com', email_verified: true } }],
      ['a user with an unverified e-mail', { uid: 'u', email: 'u@example.com', emailVerified: false },
        { uid: 'u', token: { email: 'u@example.com', email_verified: false } }],
      ['a user without the flag', { uid: 'u', email: 'u@example.com' },
        { uid: 'u', token: { email: 'u@example.com', email_verified: false } }],
      ['the guest session', { uid: 'guest', email: null, isGuest: true }, { uid: 'guest', token: {} }],
      ['the kiosk session', { uid: 'kiosk', email: null, isKiosk: true }, { uid: 'kiosk', token: {} }],
      ['a user with an empty e-mail', { uid: 'u', email: '' }, { uid: 'u', token: {} }],
    ])('presents %s as the client SDK would', (_, actor, override) => {
      expect(authOverrideFor(actor)).toEqual(override);
    });
  });

  // The root jest run (test:app) loads it without functions/node_modules;
  // harnessDependencies.spec.js checks the whole harness, this the module.
  it('imports nothing', () => {
    const source = fs.readFileSync(path.join(__dirname, 'authOverride.js'), 'utf8');

    expect(source).not.toMatch(/\brequire\s*\(/);
    expect(source).not.toMatch(/^\s*import\b/m);
  });

  // The movement API writes and reads with the Admin SDK: no deployed code
  // presents a caller to the rules any more.
  it('is used by no deployed code of functions/', () => {
    const root = path.join(__dirname, '..', '..', 'functions');
    const offenders = [];
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(entry => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', 'testing'].includes(entry.name)) {
          walk(file);
        }
      } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.spec.js')) {
        const source = fs.readFileSync(file, 'utf8');
        if (/auth_variable_override|authOverrideFor|require\([^)]*databaseRest[^)]*\)/.test(source)) {
          offenders.push(path.relative(root, file));
        }
      }
    });
    walk(root);

    expect(offenders).toEqual([]);
  });
});
