#!/usr/bin/env bash
# Puts the functions and database rules of this checkout on the
# cypress-testing Firebase project. The Cypress runs serve the app of the
# PR locally against that project (cypress/CYPRESS_TESTING_SETUP.md), so
# without this they test new app code against old functions and rules.
# The functions are built as `npm run deploy:cypress` builds them.
#
# --if-changed deploys only when they differ from what runs there. That is
# recorded in the project's database at /cypressDeployment (locked for
# clients by the rules, touched by no spec): a fingerprint of the files the
# deploy is built from, by their git blob ids with the specs left out, so a
# PR's merge commit and its branch give the same one. The record is removed
# before a deploy and written after it, so a failed deploy is retried; a
# deploy from a laptop (deploy:cypress) removes it as well. Without a
# record, or when it cannot be read, it deploys: a deploy too many costs
# minutes, one too few tests the app against old functions.
#
# Run from the repository root with its dependencies installed. Env:
# GCP_SA_KEY_CYPRESS, the JSON key of a service account that may deploy to
# cypress-testing (required in CI; elsewhere the Firebase CLI's own login
# serves); AUTH_STATIC_CREDENTIALS, the static logins of the specs
# (cypress/support/commands.js), unless functions/.env.cypress-testing
# exists already (a local deploy).
set -euo pipefail

PROJECT=cypress-testing
INSTANCE=cypress-testing-eu
DATABASE_URL=https://cypress-testing-eu.europe-west1.firebasedatabase.app
MARKER=/cypressDeployment
FIREBASE_TOOLS=firebase-tools@15

# What the deployed functions and rules are built from
BACKEND_PATHS=(
  functions
  firebase-rules-template.json
  tasks
  projects/index.js
  projects/default.json
  projects/cypress-testing.json
  projects/cypress-testing-api.json
  src/util/aircraftCategoriesData.js
  firebase.json
  .firebaserc
  .github/scripts/deploy-cypress-testing.sh
)

# The key lives in a temporary file only while this script runs
if [ "${CI:-}" = "true" ]; then
  : "${GCP_SA_KEY_CYPRESS:?GCP_SA_KEY_CYPRESS is required}"
fi
if [ -n "${GCP_SA_KEY_CYPRESS:-}" ]; then
  key_file=$(mktemp)
  trap 'rm -f "$key_file"' EXIT
  printf '%s' "$GCP_SA_KEY_CYPRESS" > "$key_file"
  export GOOGLE_APPLICATION_CREDENTIALS="$key_file"
fi

firebase() {
  npx --yes "$FIREBASE_TOOLS" "$@" --project "$PROJECT" --non-interactive
}

summary() {
  echo "$1"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    echo "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
}

fingerprint() {
  git ls-files -s -- "${BACKEND_PATHS[@]}" ':(exclude)*.spec.js' | sha256sum | cut -c1-40
}

# The recorded fingerprint, empty without one
deployed_fingerprint() {
  firebase database:get "$MARKER" --instance "$INSTANCE" | node -e '
    let json = "";
    process.stdin.on("data", chunk => json += chunk).on("end", () => {
      const value = JSON.parse(json.trim() || "null");
      process.stdout.write(typeof value === "string" ? value : "");
    });'
}

write_functions_config() {
  node tasks/generateServerConfig.js cypress-testing-api test \
    functions/project-config.generated.json "$PROJECT"
  echo 'module.exports = true;' > functions/test-config.generated.js
  # No PPR and no retention jobs on cypress-testing
  rm -f functions/ppr-config.generated.js functions/privacy-config.generated.js
  if [ ! -f "functions/.env.$PROJECT" ]; then
    : "${AUTH_STATIC_CREDENTIALS:?AUTH_STATIC_CREDENTIALS is required}"
    cat > "functions/.env.$PROJECT" <<EOF
RTDB_URL=$DATABASE_URL
RTDB_INSTANCE=$INSTANCE
RTDB_REGION=europe-west1
TESTING_ENABLED=true
AUTH_STATIC_CREDENTIALS=$AUTH_STATIC_CREDENTIALS
EOF
  fi
}

# As the app's build writes them (gulpfile.js buildFirebaseRules);
# cypress-testing-api builds the same rules
write_rules() {
  mkdir -p build
  node -e '
    const projects = require("./projects");
    const { buildRules } = require("./tasks/processFirebaseRules");
    const rules = buildRules(projects.load("cypress-testing"), { env: "test", project: "cypress-testing" });
    process.stdout.write(JSON.stringify(rules, null, 2) + "\n");
  ' > build/firebase-rules.json
}

current=$(fingerprint)

if [ "${1:-}" = "--if-changed" ]; then
  if ! recorded=$(deployed_fingerprint); then
    summary "Deploy to cypress-testing: the deployed state could not be read"
  elif [ "$recorded" = "$current" ]; then
    summary "Deploy to cypress-testing: not needed, it runs these functions and rules ($current)"
    exit 0
  elif [ -z "$recorded" ]; then
    summary "Deploy to cypress-testing: no deploy on record"
  else
    summary "Deploy to cypress-testing: it runs other functions or rules ($recorded)"
  fi
fi

summary "Deploying the functions and rules of this checkout ($current) to cypress-testing"
firebase database:remove "$MARKER" --instance "$INSTANCE" --force
(cd functions && npm ci)
write_functions_config
write_rules
# The functions first: when a change moves data from the database to the
# API, the API is there before the rules lock the nodes
firebase deploy --only functions --force
firebase deploy --only database:main
firebase database:set "$MARKER" --data "\"$current\"" --instance "$INSTANCE" --force
summary "Deployed to cypress-testing ($current)"
