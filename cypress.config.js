const { defineConfig } = require('cypress')
const projects = require('./projects')

// The Realtime Database of the deployed cypress-testing project, from its
// project config. Both runs use it: cypress-testing-api extends
// cypress-testing and keeps its database. cy.databaseRequest (in
// cypress/support/commands.js) sends it only requests the rules must refuse.
const databaseUrlOf = project => {
  const environment = (projects.load(project).environments || {}).test || {};
  const url = environment.firebaseDatabaseUrl;
  if (typeof url !== 'string' || url === '') {
    throw new Error(`projects/${project}.json has no environments.test.firebaseDatabaseUrl`);
  }
  return url;
}

module.exports = defineConfig({
  e2e: {
    baseUrl: 'http://0.0.0.0:8080/',
    specPattern: 'cypress/integration/**/*_spec.{js,jsx,ts,tsx}',
    supportFile: 'cypress/support/e2e.js',
  },
  expose: {
    databaseUrl: databaseUrlOf('cypress-testing'),
  },
  // Cypress 16 types without delay by default. Keep the previous 10ms so
  // inputs with autocomplete lookups behave as before.
  keystrokeDelay: 10,
})
