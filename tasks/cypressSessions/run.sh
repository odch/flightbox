#!/usr/bin/env bash
# The session run of Cypress (npm run cy:test:sessions): the app built from
# projects/cypress-sessions.json (firebaseAuth: false) against the Firebase
# emulators of this machine, functions and database, hermetic: the
# emulator-only project demo-cypress-sessions, no Google Cloud project, no
# secret, no Firebase Authentication emulator (session mode does not use
# Firebase Authentication). cypress/CYPRESS_TESTING_SETUP.md, «The session
# run».
#
# 1. The functions get the generated config of cypress-sessions and the
#    test sign-in (test-config.generated.js), as deploy:cypress builds them
#    for cypress-testing; TESTING_ENABLED and the database instance of the
#    triggers come from functions/.env.demo-cypress-sessions. Generated
#    files of a local deploy are put aside and restored afterwards.
# 2. `firebase emulators:exec --only functions,database` starts both; the
#    database starts locked (test/rules/emulator.rules.json) until
#    seedEmulator.js has loaded the project's built rules and the seed.
# 3. The app is served on http://0.0.0.0:8080 (strictly: a busy port
#    fails the run) and Cypress runs every spec with the run config of
#    cypress-sessions (cypress.config.js): both take the project from
#    npm_config_project, as `--project=` sets it.
#
# Needs Java (database emulator) and firebase-tools 14.27.0
# (FIREBASE_TOOLS_VERSION) on the PATH, the version CI installs
# (.github/workflows/test-pull-request.yml); another version fails the
# run, as emulators of other versions may behave differently. Port 8080
# must be free: the app runs there or not at all, never on another port
# while Cypress tests whatever answers on 8080. Extra arguments go to
# `cypress run`, e.g. --spec cypress/integration/sessions/**.
set -euo pipefail

cd "$(dirname "$0")/../.."

PROJECT=cypress-sessions
PROJECT_ID=demo-cypress-sessions
FIREBASE_TOOLS_VERSION=14.27.0
APP_PORT=8080
GENERATED=(
  functions/project-config.generated.json
  functions/test-config.generated.js
  functions/ppr-config.generated.js
  functions/privacy-config.generated.js
)

command -v firebase > /dev/null || { echo 'firebase-tools is not installed (npm install -g firebase-tools)' >&2; exit 1; }
command -v java > /dev/null || { echo 'Java is required by the database emulator' >&2; exit 1; }
installed=$(firebase --version)
if [ "$installed" != "$FIREBASE_TOOLS_VERSION" ]; then
  echo "firebase-tools $FIREBASE_TOOLS_VERSION is required, not $installed (npm install -g firebase-tools@$FIREBASE_TOOLS_VERSION)" >&2
  exit 1
fi
node -e "
  const server = require('net').createServer();
  server.once('error', error => {
    console.error('Port $APP_PORT is not free (' + error.code + '): stop what runs there first');
    process.exit(1);
  });
  server.listen($APP_PORT, '0.0.0.0', () => server.close());
"

aside=$(mktemp -d)
restore() {
  for file in "${GENERATED[@]}"; do
    rm -f "$file"
    if [ -f "$aside/$(basename "$file")" ]; then
      mv "$aside/$(basename "$file")" "$file"
    fi
  done
  rmdir "$aside"
}
trap restore EXIT

for file in "${GENERATED[@]}"; do
  if [ -f "$file" ]; then
    mv "$file" "$aside/"
  fi
done

# No PPR (mail) and no retention jobs: their generated files stay away
node tasks/generateServerConfig.js "$PROJECT" test functions/project-config.generated.json "$PROJECT_ID"
echo 'module.exports = true;' > functions/test-config.generated.js

# The arguments of `cypress run`, quoted for the command of emulators:exec
cypress_args=''
for arg in "$@"; do
  cypress_args="$cypress_args $(printf '%q' "$arg")"
done

firebase emulators:exec --only functions,database \
  --project "$PROJECT_ID" --config firebase.cypress-sessions.json \
  "node tasks/cypressSessions/seedEmulator.js && npm_config_project=$PROJECT npx start-server-and-test 'npm start -- --port $APP_PORT' http://0.0.0.0:$APP_PORT 'npx cypress run$cypress_args'"
