/** @jest-environment node */
// FA6: how the session run of Cypress is started, locally by
// tasks/cypressSessions/run.sh (npm run cy:test:sessions) and in CI by the
// job cypress_sessions of .github/workflows/test-pull-request.yml.
//
// - The script and CI use the same firebase-tools: the script fails on
//   another version, so its pin must be the one CI installs.
// - The app runs on port 8080 or not at all: with an explicit port the
//   dev server fails on a busy port instead of moving to the next one
//   while Cypress tests whatever answers on 8080.
// - The job is hermetic: no secret, no token scope beyond reading the
//   code, not in the cypress-testing concurrency group, and bounded in
//   time.
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..');
const script = fs.readFileSync(path.join(ROOT, 'tasks', 'cypressSessions', 'run.sh'), 'utf8');
const workflowText = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test-pull-request.yml'), 'utf8');
const workflow = yaml.load(workflowText);
const job = workflow.jobs.cypress_sessions;

const pinnedInScript = () => {
  const match = /^FIREBASE_TOOLS_VERSION=([0-9.]+)$/m.exec(script);
  return match && match[1];
};

const installedIn = steps => steps
  .map(step => /npm install -g firebase-tools@([0-9.]+)/.exec(step.run || ''))
  .filter(Boolean)
  .map(match => match[1]);

describe('the session run of Cypress (FA6)', () => {
  describe('tasks/cypressSessions/run.sh', () => {
    it('pins the firebase-tools that CI installs for the run', () => {
      expect(pinnedInScript()).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+$/);
      expect(installedIn(job.steps)).toEqual([pinnedInScript()]);
    });

    it('fails on another firebase-tools version', () => {
      expect(script).toMatch(/if \[ "\$installed" != "\$FIREBASE_TOOLS_VERSION" \]; then\n[^\n]*\n\s*exit 1/);
    });

    it('serves the app on a fixed port, the one Cypress waits for', () => {
      expect(script).toMatch(/^APP_PORT=8080$/m);
      expect(script).toContain("'npm start -- --port $APP_PORT' http://0.0.0.0:$APP_PORT");
    });

    it('fails before the emulators when the port of the app is busy', () => {
      const check = script.indexOf("server.listen($APP_PORT, '0.0.0.0'");
      expect(check).toBeGreaterThan(-1);
      expect(check).toBeLessThan(script.lastIndexOf('firebase emulators:exec'));
    });
  });

  describe('the CI job cypress_sessions', () => {
    it('runs the script', () => {
      expect(job.steps.map(step => step.run)).toContain('npm run cy:test:sessions');
    });

    it('may only read the code', () => {
      expect(job.permissions).toEqual({ contents: 'read' });
    });

    it('is bounded in time', () => {
      expect(job['timeout-minutes']).toBeGreaterThan(0);
      expect(job['timeout-minutes']).toBeLessThanOrEqual(60);
    });

    it('uses no secret and shares nothing with the cypress-testing runs', () => {
      expect(JSON.stringify(job)).not.toMatch(/secrets\./);
      expect(job).not.toHaveProperty('concurrency');
    });

    it('runs on PRs from forks too (hermetic, no secret)', () => {
      expect(job).not.toHaveProperty('if');
    });
  });
});
