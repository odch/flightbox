'use strict';

const {
  computeServerFees, expectedFeeTotalGross, readFeeStrategy, isFeeStrategy, normalizeRegistration,
} = require('./serverFees');
const { FeeNotComputableError, isFeeNotComputable } = require('./index');

// In-memory RTDB: `data` maps paths to their stored value; every read is
// recorded in `reads`.
const makeDb = (data) => {
  const reads = [];
  return {
    reads,
    ref: (path) => ({
      once: () => {
        reads.push(path);
        return Promise.resolve({ val: () => (path in data ? data[path] : null) });
      },
    }),
  };
};

const LSZE_ARRIVAL = {
  immatriculation: 'HBPIV', mtow: 1157, flightType: 'private', aircraftCategory: 'Flugzeug', landingCount: 1,
};

describe('functions/fees/serverFees', () => {
  describe('isFeeStrategy and readFeeStrategy', () => {
    it('counts a non-empty string only', async () => {
      expect(isFeeStrategy('lsze')).toBe(true);
      for (const value of ['', null, undefined, true, 1, {}]) {
        expect(isFeeStrategy(value)).toBe(false);
      }
      expect(await readFeeStrategy(makeDb({ '/settings/landingFeesStrategy': 'lsze' }))).toBe('lsze');
      expect(await readFeeStrategy(makeDb({ '/settings/landingFeesStrategy': true }))).toBeNull();
      expect(await readFeeStrategy(makeDb({}))).toBeNull();
    });
  });

  describe('computeServerFees', () => {
    it('answers null and reads nothing more where no strategy is set', async () => {
      const db = makeDb({});
      expect(await computeServerFees(LSZE_ARRIVAL, db)).toBeNull();
      expect(db.reads).toEqual(['/settings/landingFeesStrategy']);
    });

    it('prices from the registry where the registration is known there', async () => {
      const db = makeDb({
        '/settings/landingFeesStrategy': 'lspl',
        '/aircrafts/HBABC': { mtow: 1001, category: 'Flugzeug' },
      });
      const computed = await computeServerFees({ ...LSZE_ARRIVAL, immatriculation: 'hb-abc', mtow: 500, aircraftCategory: 'Segelflugzeug' }, db);
      expect(computed.aircraftDataSource).toBe('registry');
      expect(computed.fees.landingFeeSingle).toBe(23.13);
      expect(computed.fees.feeTotalGross).toBe(25);
    });

    it('keeps the pilot\'s values where the registry entry lacks them', async () => {
      const db = makeDb({ '/settings/landingFeesStrategy': 'lspl', '/aircrafts/HBABC': { owner: 'x' } });
      const computed = await computeServerFees({ ...LSZE_ARRIVAL, immatriculation: 'HBABC', mtow: 1001 }, db);
      expect(computed.aircraftDataSource).toBe('registry');
      expect(computed.fees.feeTotalGross).toBe(25);
    });

    it('prices from the pilot\'s values, flagged manual, for an unknown registration', async () => {
      const db = makeDb({ '/settings/landingFeesStrategy': 'lspl' });
      const computed = await computeServerFees({ ...LSZE_ARRIVAL, immatriculation: 'HBUNK', mtow: 1001 }, db);
      expect(computed).toEqual({ aircraftDataSource: 'manual', fees: expect.objectContaining({ feeTotalGross: 25 }) });
    });

    it.each(['HB.ABC', 'HB#ABC', 'HB$ABC', 'HB[A]', 'HB/ABC', ''])(
      'never reads the registry for the registration %j', async immatriculation => {
        const db = makeDb({ '/settings/landingFeesStrategy': 'lspl' });
        const computed = await computeServerFees({ ...LSZE_ARRIVAL, immatriculation, mtow: 1001 }, db);
        expect(computed.aircraftDataSource).toBe('manual');
        expect(db.reads.filter(path => path.startsWith('/aircrafts'))).toEqual([]);
      });

    it('gives club aircraft their origin', async () => {
      const db = makeDb({ '/settings/landingFeesStrategy': 'lspl', '/settings/aircrafts/club': { HBCLB: true } });
      const computed = await computeServerFees({
        immatriculation: 'HBCLB', mtow: 2000, flightType: 'private', aircraftCategory: 'Flugzeug', landingCount: 2,
      }, db);
      expect(computed.fees.feeTotalGross).toBe(14);
    });

    it('takes the fee tables of the project config for strategy default', async () => {
      const db = makeDb({ '/settings/landingFeesStrategy': 'default' });
      const feeTables = {
        landingFees: { default: { default: [{ billingProduct: 'prod_x', mtowMin: 0, mtowMax: 1499, fee: 20 }] } },
      };
      const computed = await computeServerFees(LSZE_ARRIVAL, db, { loadConfig: () => ({ feeTables }) });
      expect(computed.fees).toMatchObject({ landingFeeCode: 'prod_x', feeTotalGross: 20 });
    });

    it('throws where the strategy cannot be computed', async () => {
      await expect(computeServerFees(LSZE_ARRIVAL, makeDb({ '/settings/landingFeesStrategy': 'lszt' })))
        .rejects.toThrow(/Unknown landing-fee strategy/);
      await expect(computeServerFees(LSZE_ARRIVAL, makeDb({ '/settings/landingFeesStrategy': 'default' }),
        { loadConfig: () => ({}) })).rejects.toThrow(/Unknown landing-fee strategy/);
      await expect(computeServerFees(LSZE_ARRIVAL, makeDb({ '/settings/landingFeesStrategy': 'lszt' })))
        .rejects.toBeInstanceOf(FeeNotComputableError);
    });

    it('passes a failing read on as it is, not as a fee it cannot compute', async () => {
      const failing = new Error('database down');
      const db = {
        ref: (path) => ({
          once: () => (path === '/settings/landingFeesStrategy' ? Promise.resolve({ val: () => 'lsze' }) : Promise.reject(failing)),
        }),
      };
      const error = await computeServerFees(LSZE_ARRIVAL, db).catch(e => e);
      expect(error).toBe(failing);
      expect(isFeeNotComputable(error)).toBe(false);
    });

    it('counts no landings and go-arounds when they are missing', async () => {
      const db = makeDb({ '/settings/landingFeesStrategy': 'lsze' });
      const computed = await computeServerFees({ ...LSZE_ARRIVAL, landingCount: undefined }, db);
      expect(computed.fees.feeTotalGross).toBe(0);
    });
  });

  describe('expectedFeeTotalGross', () => {
    it('is undefined where no strategy is set', async () => {
      expect(await expectedFeeTotalGross(LSZE_ARRIVAL, makeDb({}))).toBeUndefined();
    });

    it('is the computed gross fee, whatever fee the arrival carries', async () => {
      const db = makeDb({ '/settings/landingFeesStrategy': 'lsze', '/aircrafts/HBPIV': { mtow: 1157, category: 'Flugzeug' } });
      expect(await expectedFeeTotalGross({ ...LSZE_ARRIVAL, feeTotalGross: 0.5 }, db)).toBe(30);
    });

    it('is null where a fee-determining input is missing', async () => {
      const db = makeDb({ '/settings/landingFeesStrategy': 'lsze' });
      expect(await expectedFeeTotalGross({ ...LSZE_ARRIVAL, flightType: undefined, feeTotalGross: 30 }, db)).toBeNull();
    });
  });

  describe('normalizeRegistration', () => {
    it('strips dashes and spaces and upper-cases', () => {
      expect(normalizeRegistration('hb-abc')).toBe('HBABC');
      expect(normalizeRegistration(' hb abc ')).toBe('HBABC');
      expect(normalizeRegistration(undefined)).toBe('');
    });
  });
});
