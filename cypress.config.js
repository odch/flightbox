const { defineConfig } = require('cypress')
const { cypressRunConfigOf } = require('./tasks/cypressRunConfig')

// The project this run tests, as `npm start --project=<name>` takes it
// (npm_config_project): cypress-testing (and cypress-testing-api, which
// extends it) in Firebase mode against the deployed project, or
// cypress-sessions in session mode on the emulators (cy:test:sessions).
// Without one it is cypress-testing, the run of today. Any other project
// fails the run (tasks/cypressRunConfig.js).
const project = process.env.npm_config_project || 'cypress-testing'

module.exports = defineConfig({
  e2e: {
    baseUrl: 'http://0.0.0.0:8080/',
    specPattern: 'cypress/integration/**/*_spec.{js,jsx,ts,tsx}',
    supportFile: 'cypress/support/e2e.js',
  },
  // {authMode, functionsOrigin, databaseUrl} of the project
  // (tasks/cypressRunConfig.js), for cypress/support/runConfig.js and
  // cy.databaseRequest, which sends the database only requests the rules
  // must refuse.
  expose: cypressRunConfigOf(project),
  // Cypress 16 types without delay by default. Keep the previous 10ms so
  // inputs with autocomplete lookups behave as before.
  keystrokeDelay: 10,
})
