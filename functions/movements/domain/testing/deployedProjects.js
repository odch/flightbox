'use strict';

// Test helper: every project and environment the deploy workflows build
// (.github/workflows/firebase-hosting-*.yml, plus the two Cypress
// projects). The functions build the movement policy and serve the
// movement API on each of them. policy.spec.js guards this list against
// the workflows.
const DEPLOYED_PROJECTS = Object.freeze([
  ...['lszt', 'lszm', 'lspl', 'lspv', 'lszo', 'lsze', 'lszi'].map(project => [project, 'test']),
  ...['lszt', 'lszm', 'lspv', 'lsze', 'lszo', 'lspl'].map(project => [project, 'production']),
  ['cypress-testing', 'test'],
  ['cypress-testing-api', 'test'],
]);

module.exports = { DEPLOYED_PROJECTS };
