/**
 * @jest-environment node
 */
'use strict';

const fs = require('fs');
const path = require('path');

// Every emulator script of test/rules (*.rules.js) runs in npm run
// test:rules: a script left out of the chain would pin nothing.

const ROOT = path.join(__dirname, '..', '..');
const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

describe('test/rules emulator scripts', () => {
  it.each(fs.readdirSync(__dirname).filter(name => name.endsWith('.rules.js')))('%s runs in test:rules', name => {
    expect(scripts['test:rules']).toContain(`node test/rules/${name}`);
  });

  it('runs the check that the database is closed to every client', () => {
    expect(scripts['test:rules']).toContain('node test/rules/lockedDatabase.rules.js');
  });

  it('runs the read cases of the central login\'s movement reads on the real adapter', () => {
    expect(scripts['test:rules']).toContain('node test/rules/movementApiReadCases.rules.js');
  });

  it('runs the write cases of the API\'s movement writes with the Admin SDK', () => {
    expect(scripts['test:rules']).toContain('node test/rules/movementApiWriteCases.rules.js');
  });

  it('runs the session store contract on the Realtime Database adapter', () => {
    expect(scripts['test:rules']).toContain('node test/rules/sessionStore.rules.js');
  });

  it('runs the API\'s authentication with instance sessions on the emulator', () => {
    expect(scripts['test:rules']).toContain('node test/rules/sessionAuth.rules.js');
  });

  it('runs the issuing, rotation, sign-out and cleanup of instance sessions on the emulator', () => {
    expect(scripts['test:rules']).toContain('node test/rules/sessionIssuing.rules.js');
  });

  it('runs the migration of the uid data to the e-mail keys (copy and prune) on the emulator', () => {
    expect(scripts['test:rules']).toContain('node test/rules/migrateToSessionKeys.rules.js');
  });
});
