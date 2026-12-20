/**
 * @jest-environment node
 */
'use strict';

const fs = require('fs');
const path = require('path');

// Every emulator script of test/rules (*.rules.js) runs in npm run
// test:rules: a parity script left out of the chain would pin nothing.

const ROOT = path.join(__dirname, '..', '..');
const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

describe('test/rules emulator scripts', () => {
  it.each(fs.readdirSync(__dirname).filter(name => name.endsWith('.rules.js')))('%s runs in test:rules', name => {
    expect(scripts['test:rules']).toContain(`node test/rules/${name}`);
  });

  it('runs the parity of the central login\'s movement reads', () => {
    expect(scripts['test:rules']).toContain('node test/rules/movementApiReadParity.rules.js');
  });

  it('runs the parity of the API\'s movement writes with the Admin SDK', () => {
    expect(scripts['test:rules']).toContain('node test/rules/movementApiWriteParity.rules.js');
  });
});
