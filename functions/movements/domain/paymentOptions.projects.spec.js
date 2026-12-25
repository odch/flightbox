'use strict';

// How the landing fee of an arrival can be paid on each project, per kind
// of caller: the table the web app and the pilot app both get from the
// payment API (GET /app/movements/arrivals/<key>/payment). A new project
// needs its row here.

const fs = require('fs');
const path = require('path');
const { buildServerConfigFor } = require('../../../tasks/generateServerConfig');
const { buildMovementPolicy } = require('./policy');
const { paymentOptions, paymentCaller } = require('./paymentOptions');

const PROJECTS_DIR = path.join(__dirname, '../../../projects');
const PROJECTS = fs.readdirSync(PROJECTS_DIR)
  .filter(file => file.endsWith('.json') && file !== 'default.json')
  .map(file => file.replace(/\.json$/, ''))
  .sort();

const CALLERS = {
  pilot: { uid: 'u1', isKiosk: false, isGuest: false },
  kiosk: { uid: 'kiosk', isKiosk: true, isGuest: false },
  guest: { uid: 'guest', isKiosk: false, isGuest: true },
  central: { uid: 'login:x', isKiosk: false, isGuest: false },
};

const RECIPIENT = 'Fluggruppe A';

const all = methods => ({ pilot: methods, kiosk: methods, guest: methods, central: methods });

// The methods per caller (invoice: once per recipient, here one), with a
// fee of 30, no home-base aircraft and the recipient listed for the caller.
const EXPECTED = {
  'cypress-sessions': { methods: all(['cash']), homebasePayment: false },
  'cypress-testing': { methods: all(['cash']), homebasePayment: false },
  'cypress-testing-api': { methods: all(['cash']), homebasePayment: false },
  lspl: {
    methods: {
      pilot: ['checkout', 'cash', 'invoice'],
      kiosk: ['card', 'twint', 'cash', 'invoice'],
      guest: ['checkout', 'cash', 'invoice'],
      central: ['checkout', 'cash', 'invoice'],
    },
    homebasePayment: true,
  },
  lspv: { methods: all(['cash', 'card_external', 'twint_external']), homebasePayment: false },
  lsze: {
    methods: {
      pilot: ['checkout', 'invoice'],
      kiosk: ['card_external', 'invoice'],
      guest: ['checkout', 'invoice'],
      central: ['checkout', 'invoice'],
    },
    homebasePayment: true,
  },
  lszi: { methods: all(['checkout', 'cash', 'invoice']), homebasePayment: true },
  lszm: { methods: all(['checkout', 'invoice']), homebasePayment: true },
  lszo: { methods: all(['checkout', 'cash', 'invoice']), homebasePayment: true },
  lszt: {
    methods: { pilot: ['checkout'], kiosk: ['card', 'cash'], guest: ['checkout'], central: ['checkout'] },
    homebasePayment: false,
  },
};

// 'twint': the online payment limited to TWINT.
const toOption = method => {
  if (method === 'twint') return { method: 'checkout', paymentMethodTypes: ['twint'] };
  return method === 'invoice' ? { method, invoiceRecipientName: RECIPIENT } : { method };
};

// The environments a project defines (cypress-testing and lszi have no
// production).
function environmentsOf(project) {
  const config = JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, `${project}.json`), 'utf8'));
  const defined = config.environments && typeof config.environments === 'object' ? Object.keys(config.environments) : [];
  return ['test', 'production'].filter(env => env === 'test' || defined.includes(env));
}

describe('movement domain', () => {
  describe('payment options per project', () => {
    it('has a row for every project', () => {
      const missing = PROJECTS.filter(project => !Object.prototype.hasOwnProperty.call(EXPECTED, project));
      expect(missing).toEqual([]);
      expect(Object.keys(EXPECTED).sort()).toEqual(PROJECTS);
    });

    describe.each(PROJECTS)('%s', project => {
      const expected = EXPECTED[project];

      describe.each(environmentsOf(project))('%s', env => {
        const policy = buildMovementPolicy(buildServerConfigFor(project, env));
        const offer = (caller, overrides = {}) => paymentOptions({
          arrival: { feeTotalGross: 30 },
          policy,
          caller: paymentCaller(CALLERS[caller]),
          isHomeBase: false,
          invoiceRecipientNames: [RECIPIENT],
          ...overrides,
        });

        it.each(Object.keys(CALLERS))('offers %s the configured methods', caller => {
          if (!expected) {
            throw new Error(`No expected payment options for project ${project}: add its row to EXPECTED`);
          }
          expect(offer(caller)).toEqual({
            due: true, amount: 30, currency: 'CHF', state: 'open', options: expected.methods[caller].map(toOption),
          });
        });

        it('asks nothing without a fee', () => {
          Object.keys(CALLERS).forEach(caller => {
            expect(offer(caller, { arrival: { feeTotalGross: 0 } })).toEqual({
              due: false, amount: 0, currency: 'CHF', state: 'open', options: [],
            });
          });
        });

        it('asks for home-base aircraft only with homebasePayment', () => {
          expect(policy.homebasePayment === true).toBe(expected.homebasePayment);
          Object.keys(CALLERS).forEach(caller => {
            expect(offer(caller, { isHomeBase: true }).due).toBe(expected.homebasePayment);
          });
        });

        it('offers no invoice without a recipient', () => {
          Object.keys(CALLERS).forEach(caller => {
            expect(offer(caller, { invoiceRecipientNames: [] }).options)
              .toEqual(expected.methods[caller].filter(method => method !== 'invoice').map(toOption));
          });
        });
      });
    });
  });
});
