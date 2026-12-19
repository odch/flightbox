/** @jest-environment node */
const fs = require('fs');
const path = require('path');
const Vinyl = require('vinyl');
const projects = require('../projects');

const TEMPLATE = path.join(__dirname, '..', 'firebase-rules-template.json');

const PROJECT_NAMES = fs.readdirSync(path.join(__dirname, '..', 'projects'))
  .filter(file => file.endsWith('.json') && file !== 'default.json')
  .map(file => file.replace(/\.json$/, ''))
  .sort();

const CASES = PROJECT_NAMES.flatMap(project =>
  Object.keys(projects.load(project).environments).map(env => [project, env])
);

// The project/envs with movementDetectionEnabled (projects/*.json).
const DETECTION_TARGETS = ['lsze/test', 'lsze/production', 'lszt/test', 'lszt/production'];
const DETECTION_PROJECTS = [...new Set(DETECTION_TARGETS.map(target => target.split('/')[0]))];

// lsze with the feature on in test only, to check the env handling.
function lszeTestOnly() {
  const conf = projects.load('lsze');
  return {
    ...conf,
    environments: {
      ...conf.environments,
      production: { ...conf.environments.production, movementDetectionEnabled: false },
    },
  };
}

const EXPECTED_NODE = {
  '.read': false,
  '.write': false,
  days: { $date: { detections: { '.indexOn': ['source'] } } },
  aircraftAddresses: { '.indexOn': ['at'] }
};

// The rules without any movement detection handling.
function plainRules(rulesModule, conf) {
  const obj = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8'));
  rulesModule.process(obj, conf);
  return obj;
}

// Runs the template through the gulp stream like gulpfile.js does.
function runStream(rulesModule, conf) {
  return new Promise((resolve, reject) => {
    const stream = rulesModule(conf);
    stream.on('data', file => resolve(JSON.parse(String(file.contents))));
    stream.on('error', reject);
    stream.write(new Vinyl({
      path: TEMPLATE,
      contents: fs.readFileSync(TEMPLATE)
    }));
    stream.end();
  });
}

describe('tasks', () => {
  describe('processFirebaseRules', () => {
    const saved = {};

    beforeEach(() => {
      saved.ENV = process.env.ENV;
      saved.npm_config_project = process.env.npm_config_project;
      delete process.env.ENV;
      delete process.env.npm_config_project;
    });

    afterEach(() => {
      Object.keys(saved).forEach(key => {
        if (saved[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = saved[key];
        }
      });
    });

    // Loaded once, before any ENV change in a test, like gulpfile.js does
    // (jest.isolateModules breaks the old readable-stream of gulp-through).
    const load = () => require('./processFirebaseRules');

    it.each(CASES)('%s / %s: adds the movementDetections node only where enabled', (project, env) => {
      const rules = load();
      const conf = projects.load(project);
      const actual = rules.buildRules(conf, { env, project });
      if (DETECTION_TARGETS.includes(`${project}/${env}`)) {
        expect(actual.rules.movementDetections).toEqual(EXPECTED_NODE);
        const keys = Object.keys(actual.rules);
        expect(keys[keys.length - 1]).toBe('movementDetections');
        const { movementDetections, ...rest } = actual.rules;
        expect({ rules: rest }).toEqual(plainRules(rules, conf));
      } else {
        expect(actual.rules).not.toHaveProperty('movementDetections');
        expect(JSON.stringify(actual)).toBe(JSON.stringify(plainRules(rules, conf)));
      }
    });

    // The operator check reads the detections through the app API
    // (functions/movementDetections): no rule below the node may grant a
    // client a read or a write, whatever is nested.
    it.each(DETECTION_TARGETS)('%s: grants clients no read of the movement detections anywhere', target => {
      const [project, env] = target.split('/');
      const node = load().buildRules(projects.load(project), { env, project }).rules.movementDetections;
      const grants = [];
      const walk = (value, at) => Object.entries(value).forEach(([key, child]) => {
        if (key === '.read' || key === '.write' || key === '.validate') {
          grants.push([`${at}/${key}`, child]);
        } else if (child && typeof child === 'object' && !Array.isArray(child)) {
          walk(child, `${at}/${key}`);
        }
      });
      walk(node, 'movementDetections');
      expect(grants).toEqual([
        ['movementDetections/.read', false],
        ['movementDetections/.write', false],
      ]);
      expect(JSON.stringify(node)).not.toContain('auth');
      expect(JSON.stringify(node)).not.toContain('movementDetectionVisible');
    });

    // The hash of the detection job's service token (/serviceTokens) is for
    // the functions only: no rule may open it, and nothing at the root may
    // grant access to unlisted paths.
    it.each(CASES)('%s / %s: gives clients no access to /serviceTokens', (project, env) => {
      const actual = load().buildRules(projects.load(project), { env, project });
      expect(actual.rules).not.toHaveProperty('serviceTokens');
      expect(actual.rules).not.toHaveProperty('.read');
      expect(actual.rules).not.toHaveProperty('.write');
      expect(Object.keys(actual.rules).filter(key => key.startsWith('$'))).toEqual([]);
    });

    // The logins, profiles, passkeys and the read access list go through
    // the API (functions/account): no client reads or writes them, admins
    // included.
    it.each(CASES)('%s / %s: locks the account nodes for clients', (project, env) => {
      const actual = load().buildRules(projects.load(project), { env, project });
      expect(actual.rules.logins).toEqual({ '.read': false, '.write': false });
      expect(actual.rules.profiles).toEqual({ '.read': false, '.write': false });
      expect(actual.rules.webauthnCredentials).toEqual({ '.read': false, '.write': false });
      expect(actual.rules.settings.readAccess).toEqual({ '.read': false, '.write': false });
      const text = JSON.stringify(actual);
      expect(text).not.toContain('readAccessEntryRead');
      expect(text).not.toContain('$login_id');
      expect(text).not.toContain('$profile_id');
      expect(text).not.toContain('$email');
    });

    // The card payments go through the API (functions/movements,
    // arrivalPaymentRoutes): only the functions and the payment service
    // write them, with the Admin SDK.
    it.each(CASES)('%s / %s: locks /card-payments for clients', (project, env) => {
      const actual = load().buildRules(projects.load(project), { env, project });
      expect(actual.rules['card-payments']).toEqual({ '.read': false, '.write': false });
      const text = JSON.stringify(actual);
      expect(text).not.toContain('cardPayment');
      expect(text).not.toContain('scopeCardPaymentsToOwner');
      expect(text).not.toContain('$card_payment_id');
    });

    // Only the server (the payment API and the card payment trigger) sets,
    // changes or removes the payment method of an arrival; a client may
    // rewrite it unchanged.
    it.each(CASES)('%s / %s: keeps the payment method of arrivals for the server', (project, env) => {
      const actual = load().buildRules(projects.load(project), { env, project });
      const arrival = actual.rules.arrivals.$arrival_id;
      expect(arrival['.validate']).toContain(
        "(!data.child('paymentMethod').exists() || newData.child('paymentMethod').exists())");
      expect(arrival.paymentMethod['.validate']).toBe("newData.hasChildren(['method'])"
        + " && newData.child('method').val() === data.child('method').val()"
        + " && newData.child('status').val() === data.child('status').val()"
        + " && newData.child('invoiceRecipientName').val() === data.child('invoiceRecipientName').val()");
      expect(arrival.paymentMethod.method).toHaveProperty(['.validate']);
      expect(arrival.paymentMethod.invoiceRecipientName).toHaveProperty(['.validate']);
    });

    it('lspl no longer scopes card payments to their owner', () => {
      expect(projects.load('lspl')).not.toHaveProperty('scopeCardPaymentsToOwner');
    });

    it('reads the env from ENV and the project from npm_config_project by default', () => {
      const rules = load();
      const conf = lszeTestOnly();
      process.env.npm_config_project = 'lsze';
      expect(rules.buildRules(conf).rules).toHaveProperty('movementDetections');
      process.env.ENV = 'production';
      expect(rules.buildRules(conf).rules).not.toHaveProperty('movementDetections');
    });

    it('leaves configs without environments untouched', () => {
      const rules = load();
      const obj = { rules: {} };
      expect(rules.injectMovementDetectionRules(obj, { aerodrome: {} }, 'test', { project: 'lsxy' })).toEqual({ rules: {} });
    });

    it('injects into a copy of the node, never a shared object', () => {
      const rules = load();
      const conf = projects.load('lsze');
      const a = rules.buildRules(conf, { env: 'test', project: 'lsze' });
      a.rules.movementDetections.days.$date['.read'] = 'true';
      expect(rules.buildRules(conf, { env: 'test', project: 'lsze' }).rules.movementDetections).toEqual(EXPECTED_NODE);
    });

    describe('gulp stream (unmerged projects.load config, as in gulpfile.js)', () => {
      it('adds the node for lsze when ENV is unset (npm run build)', async () => {
        const rules = load();
        process.env.npm_config_project = 'lsze';
        const actual = await runStream(rules, projects.load('lsze'));
        expect(actual.rules.movementDetections).toEqual(EXPECTED_NODE);
      });

      it('reads ENV at call time: production set after the module is loaded has no node', async () => {
        const rules = load();
        process.env.npm_config_project = 'lsze';
        process.env.ENV = 'production';
        const actual = await runStream(rules, lszeTestOnly());
        expect(actual.rules).not.toHaveProperty('movementDetections');
        expect(JSON.stringify(actual)).toBe(JSON.stringify(plainRules(rules, lszeTestOnly())));
      });

      it('adds the node for lsze production with ENV=production (npm run build:prod)', async () => {
        const rules = load();
        process.env.npm_config_project = 'lsze';
        process.env.ENV = 'production';
        const actual = await runStream(rules, projects.load('lsze'));
        expect(actual.rules.movementDetections).toEqual(EXPECTED_NODE);
      });

      it.each(PROJECT_NAMES.filter(project => !DETECTION_PROJECTS.includes(project)))('renders %s byte-identically', async project => {
        const rules = load();
        process.env.npm_config_project = project;
        const actual = await runStream(rules, projects.load(project));
        expect(JSON.stringify(actual)).toBe(JSON.stringify(plainRules(rules, projects.load(project))));
      });
    });
  });
});
