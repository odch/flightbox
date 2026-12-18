'use strict';

const {
  computeFees, getAircraftOrigin, AircraftOrigin, FeeNotComputableError, isFeeNotComputable,
} = require('./index');
const lspl = require('./landingFeeStrategies/lspl');

// These tables are copied verbatim from src/util/landingFeeStrategies/lspl.spec.ts.
// They are the parity contract: the server strategy MUST return the same fee
// the client shows, or customers are charged an amount different from what they
// were quoted.
const LANDING_FEE_CASES = [
  [0, 'private', AircraftOrigin.HOME_BASE, 'Flugzeug', 7],
  [1000, 'private', AircraftOrigin.HOME_BASE, 'Flugzeug', 7],
  [2000, 'private', AircraftOrigin.HOME_BASE, 'Flugzeug', 7],
  [50000, 'private', AircraftOrigin.HOME_BASE, 'Flugzeug', 7],
  [1000, 'private', AircraftOrigin.CLUB, 'Flugzeug', 7],
  [1000, 'private', AircraftOrigin.HOME_BASE, 'Motorsegler', 7],
  [1000, 'private', AircraftOrigin.HOME_BASE, 'Eigenbauflugzeug', 7],
  [1000, 'instruction', AircraftOrigin.HOME_BASE, 'Flugzeug', 7],
  [1000, 'instruction', AircraftOrigin.CLUB, 'Flugzeug', 7],
  [2000, 'instruction', AircraftOrigin.HOME_BASE, 'Flugzeug', 7],
  [0, 'glider_private_self', AircraftOrigin.HOME_BASE, 'Segelflugzeug', 7],
  [0, 'glider_private_winch', AircraftOrigin.HOME_BASE, 'Segelflugzeug', 7],
  [0, 'glider_instruction_self', AircraftOrigin.HOME_BASE, 'Segelflugzeug', 7],
  [0, 'glider_instruction_winch', AircraftOrigin.HOME_BASE, 'Segelflugzeug', 7],
  [0, 'private', AircraftOrigin.HOME_BASE, 'Hubschrauber', 7],
  [2000, 'private', AircraftOrigin.HOME_BASE, 'Hubschrauber', 7],
  [1000, 'instruction', AircraftOrigin.HOME_BASE, 'Eigenbauhubschrauber', 7],
  [0, 'private', AircraftOrigin.OTHER, 'Flugzeug', 18.5],
  [500, 'private', AircraftOrigin.OTHER, 'Flugzeug', 18.5],
  [1000, 'private', AircraftOrigin.OTHER, 'Flugzeug', 18.5],
  [1001, 'private', AircraftOrigin.OTHER, 'Flugzeug', 23.13],
  [2000, 'private', AircraftOrigin.OTHER, 'Flugzeug', 23.13],
  [50000, 'private', AircraftOrigin.OTHER, 'Flugzeug', 23.13],
  [50001, 'private', AircraftOrigin.OTHER, 'Flugzeug', undefined],
  [800, 'private', AircraftOrigin.OTHER, 'Motorsegler', 18.5],
  [1500, 'private', AircraftOrigin.OTHER, 'Motorsegler', 23.13],
  [0, 'glider_private_self', AircraftOrigin.OTHER, 'Segelflugzeug', 18.5],
  [0, 'glider_private_winch', AircraftOrigin.OTHER, 'Segelflugzeug', 18.5],
  [800, 'instruction', AircraftOrigin.OTHER, 'Flugzeug', 18.5],
  [2000, 'instruction', AircraftOrigin.OTHER, 'Flugzeug', 23.13],
  [800, 'private', AircraftOrigin.OTHER, 'Hubschrauber', 18.5],
  [1500, 'private', AircraftOrigin.OTHER, 'Hubschrauber', 23.13],
  [50000, 'private', AircraftOrigin.OTHER, 'Hubschrauber', 23.13],
  [50001, 'private', AircraftOrigin.OTHER, 'Hubschrauber', undefined],
  [1000, 'private', AircraftOrigin.OTHER, 'Eigenbauhubschrauber', 18.5],
  [800, 'aerotow', AircraftOrigin.HOME_BASE, 'Flugzeug', 8],
  [800, 'aerotow', AircraftOrigin.CLUB, 'Flugzeug', 8],
  [800, 'aerotow', AircraftOrigin.OTHER, 'Flugzeug', 8],
  [2000, 'aerotow', AircraftOrigin.OTHER, 'Flugzeug', 8],
  [0, 'glider_private_aerotow', AircraftOrigin.HOME_BASE, 'Segelflugzeug', undefined],
  [0, 'glider_private_aerotow', AircraftOrigin.OTHER, 'Segelflugzeug', undefined],
  [0, 'glider_instruction_aerotow', AircraftOrigin.HOME_BASE, 'Segelflugzeug', undefined],
  [0, 'glider_instruction_aerotow', AircraftOrigin.OTHER, 'Segelflugzeug', undefined],
  [0, 'private', AircraftOrigin.OTHER, 'Ballon (Heissluft)', 18.5],
  [0, 'private', AircraftOrigin.HOME_BASE, 'Ballon (Heissluft)', 18.5],
  [0, 'private', AircraftOrigin.OTHER, 'Ballon (Gas)', 18.5],
  [0, 'private', AircraftOrigin.OTHER, 'Luftschiff (Heissluft)', 18.5],
];

const VAT_CASES = [
  ['private', AircraftOrigin.HOME_BASE, 'Flugzeug', 0],
  ['private', AircraftOrigin.CLUB, 'Flugzeug', 0],
  ['instruction', AircraftOrigin.HOME_BASE, 'Flugzeug', 0],
  ['instruction', AircraftOrigin.CLUB, 'Flugzeug', 0],
  ['private', AircraftOrigin.HOME_BASE, 'Hubschrauber', 0],
  ['private', AircraftOrigin.HOME_BASE, 'Motorsegler', 0],
  ['glider_private_self', AircraftOrigin.HOME_BASE, 'Segelflugzeug', 0],
  ['glider_private_winch', AircraftOrigin.HOME_BASE, 'Segelflugzeug', 0],
  ['aerotow', AircraftOrigin.HOME_BASE, 'Flugzeug', 0],
  ['aerotow', AircraftOrigin.OTHER, 'Flugzeug', 0],
  ['glider_private_aerotow', AircraftOrigin.HOME_BASE, 'Segelflugzeug', 0],
  ['glider_instruction_aerotow', AircraftOrigin.OTHER, 'Segelflugzeug', 0],
  ['private', AircraftOrigin.OTHER, 'Flugzeug', 8.1],
  ['instruction', AircraftOrigin.OTHER, 'Flugzeug', 8.1],
  ['private', AircraftOrigin.OTHER, 'Hubschrauber', 8.1],
  ['private', AircraftOrigin.OTHER, 'Motorsegler', 8.1],
  ['glider_private_self', AircraftOrigin.OTHER, 'Segelflugzeug', 8.1],
  ['glider_private_winch', AircraftOrigin.OTHER, 'Segelflugzeug', 8.1],
  ['private', AircraftOrigin.OTHER, 'Ballon (Heissluft)', 8.1],
  ['private', AircraftOrigin.HOME_BASE, 'Ballon (Heissluft)', 8.1],
  ['private', AircraftOrigin.OTHER, 'Ballon (Gas)', 8.1],
  ['private', AircraftOrigin.OTHER, 'Luftschiff (Heissluft)', 8.1],
];

describe('functions/fees (lspl strategy — client parity)', () => {
  describe('getLandingFee', () => {
    it.each(LANDING_FEE_CASES)(
      'getLandingFee(%i, %s, %s, %s) === %s',
      (mtow, flightType, aircraftOrigin, aircraftCategory, expected) => {
        const result = lspl.getLandingFee(mtow, flightType, aircraftOrigin, aircraftCategory);
        if (expected === undefined) {
          expect(result).toBeUndefined();
        } else {
          expect(result.fee).toBe(expected);
        }
      }
    );
  });

  describe('getGoAroundFee', () => {
    it('always returns undefined for lspl', () => {
      expect(lspl.getGoAroundFee(1000, 'private', AircraftOrigin.OTHER, 'Flugzeug')).toBeUndefined();
      expect(lspl.getGoAroundFee(800, 'aerotow', AircraftOrigin.HOME_BASE, 'Flugzeug')).toBeUndefined();
    });
  });

  describe('getVatRate', () => {
    it.each(VAT_CASES)(
      'getVatRate(%s, %s, %s) === %s',
      (flightType, aircraftOrigin, aircraftCategory, expected) => {
        expect(lspl.getVatRate(flightType, aircraftOrigin, aircraftCategory)).toBe(expected);
      }
    );
  });

  describe('computeFees (totals + rounding)', () => {
    it('non-homebase plane, 1 landing: net + 8.1% VAT, rounded to 5 cents', () => {
      const fees = computeFees({
        strategy: 'lspl',
        mtow: 1001,
        flightType: 'private',
        aircraftOrigin: AircraftOrigin.OTHER,
        aircraftCategory: 'Flugzeug',
        landingCount: 1,
      });
      expect(fees.landingFeeSingle).toBe(23.13);
      expect(fees.landingFeeTotal).toBe(23.13);
      expect(fees.feeTotalNet).toBe(23.13);
      expect(fees.feeVat).toBe(1.87); // round(23.13 * 0.081, 1c)
      expect(fees.feeTotalGross).toBe(25); // 23.13 + 1.87 = 25.00, 5-cent rounded
      expect(fees.feeRoundingDifference).toBe(0);
    });

    it('homebase plane, 2 landings: no VAT', () => {
      const fees = computeFees({
        strategy: 'lspl',
        mtow: 1000,
        flightType: 'private',
        aircraftOrigin: AircraftOrigin.HOME_BASE,
        aircraftCategory: 'Flugzeug',
        landingCount: 2,
      });
      expect(fees.landingFeeSingle).toBe(7);
      expect(fees.landingFeeTotal).toBe(14);
      expect(fees.feeTotalNet).toBe(14);
      expect(fees.feeVat).toBe(0);
      expect(fees.feeTotalGross).toBe(14);
    });

    it('returns an empty object when inputs are incomplete', () => {
      expect(computeFees({ strategy: 'lspl', flightType: 'private' })).toEqual({});
      expect(computeFees({ strategy: 'lspl', mtow: 1000, aircraftOrigin: AircraftOrigin.OTHER })).toEqual({});
    });

    it('throws for a strategy that is not available server-side', () => {
      expect(() => computeFees({ strategy: 'lszt', mtow: 1000, flightType: 'private', aircraftOrigin: AircraftOrigin.OTHER, aircraftCategory: 'Flugzeug', landingCount: 1 }))
        .toThrow(/Unknown landing-fee strategy/);
    });
  });

  describe('getAircraftOrigin', () => {
    const settings = { club: { 'HBABC': true }, homeBase: { 'HBXYZ': true } };
    it('classifies club, home-base, other, and unknown', () => {
      expect(getAircraftOrigin('HBABC', settings)).toBe(AircraftOrigin.CLUB);
      expect(getAircraftOrigin('HBXYZ', settings)).toBe(AircraftOrigin.HOME_BASE);
      expect(getAircraftOrigin('HBZZZ', settings)).toBe(AircraftOrigin.OTHER); // unknown reg -> OTHER (no discount)
      expect(getAircraftOrigin(undefined, settings)).toBeUndefined();
    });
  });
});

// Copied verbatim from src/util/landingFeeStrategies/lsze.spec.ts: the parity
// contract for LSZE (fees declared including VAT, net fee rounded to cents).
const LSZE_LANDING_FEE_CASES = [
  [0, 'Flugzeug', 18.5],
  [0, 'Hubschrauber', 18.5],
  [1000, 'Flugzeug', 18.5],
  [1000, 'Hubschrauber', 18.5],
  [1001, 'Flugzeug', 27.75],
  [1001, 'Hubschrauber', 27.75],
  [2000, 'Flugzeug', 27.75],
  [2000, 'Hubschrauber', 27.75],
  [2001, 'Flugzeug', 37],
  [2001, 'Hubschrauber', 55.5],
  [3000, 'Flugzeug', 37],
  [3000, 'Hubschrauber', 55.5],
  // > 3000 kg: CHF 20 per ton (incl. VAT)
  [3001, 'Flugzeug', 74.01],
  [3001, 'Hubschrauber', 74.01],
  [4000, 'Flugzeug', 74.01],
  [4000, 'Hubschrauber', 74.01],
  [4001, 'Flugzeug', 92.51],
  [4001, 'Hubschrauber', 92.51],
  [5000, 'Flugzeug', 92.51],
  [5000, 'Hubschrauber', 92.51],
  [50000, 'Flugzeug', 925.07],
  [50000, 'Hubschrauber', 925.07],
];

describe('functions/fees (lsze strategy — client parity)', () => {
  const lsze = require('./landingFeeStrategies/lsze');

  it.each(LSZE_LANDING_FEE_CASES)('getLandingFee(%i, %s) === %s', (mtow, aircraftCategory, expected) => {
    expect(lsze.getLandingFee(mtow, undefined, undefined, aircraftCategory).fee).toBe(expected);
  });

  it('applies the same tariff to every flight type and aircraft origin', () => {
    ['private', 'instruction', 'aerotow', 'glider_private_self'].forEach(flightType => {
      Object.values(AircraftOrigin).forEach(origin => {
        expect(lsze.getLandingFee(1157, flightType, origin, 'Flugzeug')).toEqual({ fee: 27.75 });
      });
    });
  });

  it('has no go-around fee and 8.1% VAT', () => {
    expect(lsze.getGoAroundFee(1000, 'private', AircraftOrigin.OTHER, 'Flugzeug')).toBeUndefined();
    expect(lsze.getVatRate(undefined, undefined, 'Flugzeug')).toBe(8.1);
  });

  it('computeFees: 1157 kg plane, 1 landing is CHF 30.00 gross', () => {
    expect(computeFees({
      strategy: 'lsze',
      mtow: 1157,
      flightType: 'private',
      aircraftOrigin: AircraftOrigin.OTHER,
      aircraftCategory: 'Flugzeug',
      landingCount: 1,
    })).toEqual({
      landingFeeSingle: 27.75,
      landingFeeTotal: 27.75,
      feeTotalNet: 27.75,
      feeVat: 2.25, // round(27.75 * 0.081, 1c)
      feeRoundingDifference: 0,
      feeTotalGross: 30,
    });
  });

  it('computeFees: 3 landings with a go-around', () => {
    const fees = computeFees({
      strategy: 'lsze',
      mtow: 900,
      flightType: 'instruction',
      aircraftOrigin: AircraftOrigin.CLUB,
      aircraftCategory: 'Flugzeug',
      landingCount: 3,
      goAroundCount: 1,
    });
    expect(fees.landingFeeTotal).toBe(55.5);
    expect(fees.goAroundFeeTotal).toBeUndefined();
    expect(fees.feeVat).toBe(4.5); // round(55.5 * 0.081 = 4.4955, 1c)
    expect(fees.feeTotalGross).toBe(60);
  });
});

describe('functions/fees: tariff data identical to the client', () => {
  const path = require('path');
  const clientData = name => require(path.join(__dirname, '../../src/util/landingFeeStrategies', `${name}_data.json`));

  it.each(['lspl', 'lsze', 'lszm', 'lszo'])('%s_data.json', name => {
    expect(require(`./landingFeeStrategies/${name}_data.json`)).toEqual(clientData(name));
  });
});

describe('functions/fees (lszo strategy)', () => {
  it('computeFees: 1157 kg plane, 1 landing is CHF 19.00 gross', () => {
    expect(computeFees({
      strategy: 'lszo',
      mtow: 1157,
      flightType: 'private',
      aircraftOrigin: AircraftOrigin.OTHER,
      aircraftCategory: 'Flugzeug',
      landingCount: 1,
    })).toEqual({
      landingFeeSingle: 17.58,
      landingFeeTotal: 17.58,
      feeTotalNet: 17.58,
      feeVat: 1.42, // round(17.58 * 0.081 = 1.42398, 1c)
      feeRoundingDifference: 0,
      feeTotalGross: 19,
    });
  });

  it('computeFees: instruction with a club aircraft, without VAT', () => {
    expect(computeFees({
      strategy: 'lszo',
      mtow: 1157,
      flightType: 'instruction',
      aircraftOrigin: AircraftOrigin.CLUB,
      aircraftCategory: 'Flugzeug',
      landingCount: 2,
    })).toEqual({
      landingFeeSingle: 9,
      landingFeeTotal: 18,
      feeTotalNet: 18,
      feeVat: 0,
      feeRoundingDifference: 0,
      feeTotalGross: 18,
    });
  });
});

describe('functions/fees (default strategy: the project\'s fee tables)', () => {
  const FEE_TABLES = {
    landingFees: {
      instruction: {
        club: [{ mtowMin: 0, mtowMax: 750, fee: 11 }, { mtowMin: 751, fee: 15 }],
        default: [{ billingProduct: 'prod_x', mtowMin: 0, fee: 16 }],
      },
      default: {
        default: [{ billingProduct: 'prod_x', mtowMin: 0, mtowMax: 1499, fee: 20 }, { mtowMin: 1500, fee: 50 }],
      },
    },
    goAroundFees: {
      default: { default: [{ mtowMin: 0, fee: 10 }] },
    },
  };

  it('prices by flight type, aircraft origin and weight band, fees including VAT', () => {
    expect(computeFees({
      strategy: 'default',
      feeTables: FEE_TABLES,
      mtow: 1157,
      flightType: 'private',
      aircraftOrigin: AircraftOrigin.OTHER,
      aircraftCategory: 'Flugzeug',
      landingCount: 2,
      goAroundCount: 1,
    })).toEqual({
      landingFeeSingle: 20,
      landingFeeCode: 'prod_x',
      landingFeeTotal: 40,
      goAroundFeeSingle: 10,
      goAroundFeeTotal: 10,
      feeTotalNet: 50,
      feeVat: 0,
      feeRoundingDifference: 0,
      feeTotalGross: 50,
    });
    expect(computeFees({
      strategy: 'default',
      feeTables: FEE_TABLES,
      mtow: 700,
      flightType: 'instruction',
      aircraftOrigin: AircraftOrigin.CLUB,
      aircraftCategory: 'Flugzeug',
      landingCount: 1,
    }).landingFeeSingle).toBe(11);
  });

  it('has no go-around fee without its table', () => {
    const fees = computeFees({
      strategy: 'default',
      feeTables: { landingFees: FEE_TABLES.landingFees },
      mtow: 2000,
      flightType: 'private',
      aircraftOrigin: AircraftOrigin.OTHER,
      aircraftCategory: 'Flugzeug',
      landingCount: 1,
      goAroundCount: 2,
    });
    expect(fees.landingFeeSingle).toBe(50);
    expect(fees.goAroundFeeSingle).toBeUndefined();
    expect(fees.feeTotalGross).toBe(50);
  });

  it('throws, as the app does, when no weight band holds the MTOW', () => {
    expect(() => computeFees({
      strategy: 'default',
      feeTables: FEE_TABLES,
      mtow: 750.5,
      flightType: 'instruction',
      aircraftOrigin: AircraftOrigin.CLUB,
      aircraftCategory: 'Flugzeug',
      landingCount: 1,
    })).toThrow("No fees defined for MTOW 750.5 and flight type 'instruction'");
  });

  it('is not available without a landing fee table', () => {
    const args = { mtow: 1000, flightType: 'private', aircraftOrigin: AircraftOrigin.OTHER, aircraftCategory: 'Flugzeug' };
    expect(() => computeFees({ strategy: 'default', ...args })).toThrow("Unknown landing-fee strategy 'default'");
    expect(() => computeFees({ strategy: 'default', feeTables: { goAroundFees: FEE_TABLES.goAroundFees }, ...args }))
      .toThrow("Unknown landing-fee strategy 'default'");
  });

  it('knows no strategy by an inherited name', () => {
    const args = { mtow: 1000, flightType: 'private', aircraftOrigin: AircraftOrigin.OTHER, aircraftCategory: 'Flugzeug' };
    expect(() => computeFees({ strategy: 'constructor', ...args })).toThrow("Unknown landing-fee strategy 'constructor'");
  });
});

describe('functions/fees: a fee the strategy cannot compute', () => {
  const args = { mtow: 1000, flightType: 'private', aircraftOrigin: AircraftOrigin.OTHER, aircraftCategory: 'Flugzeug', landingCount: 1 };
  const thrown = (call) => {
    try {
      call();
    } catch (error) {
      return error;
    }
    throw new Error('expected a throw');
  };

  it.each([
    ['an unknown strategy', () => computeFees({ ...args, strategy: 'lszt' })],
    ['default without a landing fee table', () => computeFees({ ...args, strategy: 'default' })],
    ['a weight the fee table does not cover', () => computeFees({
      ...args, strategy: 'default', mtow: 5000,
      feeTables: { landingFees: { default: { default: [{ mtowMax: 2000, fee: 20 }] } } },
    })],
    ['a flight type the tariff does not know', () => computeFees({
      ...args, strategy: 'lszm', aircraftCategory: 'Segelflugzeug', flightType: 'unknown', aircraftOrigin: AircraftOrigin.HOME_BASE,
    })],
  ])('is a FeeNotComputableError for %s, keeping the message', (label, call) => {
    const error = thrown(call);
    expect(error).toBeInstanceOf(FeeNotComputableError);
    expect(error.name).toBe('FeeNotComputableError');
    expect(error.code).toBe('fee-not-computable');
    expect(isFeeNotComputable(error)).toBe(true);
    expect(error.message).not.toBe('');
  });

  it('keeps the strategy\'s own message and error as the cause', () => {
    const error = thrown(() => computeFees({
      ...args, strategy: 'default', mtow: 5000,
      feeTables: { landingFees: { default: { default: [{ mtowMax: 2000, fee: 20 }] } } },
    }));
    expect(error.message).toBe("No fees defined for MTOW 5000 and flight type 'private'");
    expect(error.cause).toBeInstanceOf(Error);
  });

  it('tells any other error apart', () => {
    expect(isFeeNotComputable(new Error('database down'))).toBe(false);
    expect(isFeeNotComputable(undefined)).toBe(false);
    expect(isFeeNotComputable(null)).toBe(false);
    expect(isFeeNotComputable('fee-not-computable')).toBe(false);
  });
});
