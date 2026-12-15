// Parity: the server's port of the default tariff (functions/fees, strategy
// `default`, used by computeArrivalFeesOnWrite) prices every arrival like the
// app's wizard, with the fee tables of each project that uses it as the
// server config hands them over (feeTables, tasks/generateServerConfig.js)
// and as the wizard gets them (webpack.config.js): fee, billing product and
// VAT rate, or the same error, for all weight band edges, flight types and
// aircraft origins.
const projects = require('../../../projects');
const { buildServerConfigFor } = require('../../../tasks/generateServerConfig');
const { tableStrategy } = require('../../../functions/fees/landingFeeStrategies/default');

const FLIGHT_TYPES = [
  'private', 'instruction', 'aerotow', 'commercial', 'military',
  'glider_private_aerotow', 'glider_private_winch', 'glider_private_self',
  'glider_instruction_aerotow', 'glider_instruction_winch', 'glider_instruction_self',
];
const ORIGINS = ['club', 'homeBase', 'other'];

const outcome = fn => {
  try {
    return { value: fn() };
  } catch (e) {
    return { error: e.message };
  }
};

const edgesOf = tables => Object.values(tables)
  .flatMap(byType => Object.values(byType))
  .flatMap(byOrigin => Object.values(byOrigin))
  .flatMap(ranges => ranges)
  .flatMap(range => [range.mtowMin, range.mtowMax])
  .filter(edge => edge !== undefined);

describe('default tariff: server and app agree', () => {
  let client;

  afterEach(() => {
    delete global.__LANDING_FEES__;
    delete global.__GO_AROUND_FEES__;
  });

  // The projects without a tariff of their own and with fee tables.
  it.each(['lszt', 'lspv'])('for %s', project => {
    const { aerodrome } = projects.load(project);
    global.__LANDING_FEES__ = aerodrome.landingFees;
    global.__GO_AROUND_FEES__ = aerodrome.goAroundFees;
    jest.isolateModules(() => {
      client = require('./default').default;
    });
    const server = tableStrategy(buildServerConfigFor(project, 'test').feeTables);

    const edges = edgesOf({ landing: aerodrome.landingFees || {}, goAround: aerodrome.goAroundFees || {} });
    const mtows = [0, 1, ...edges.flatMap(edge => [edge - 1, edge - 0.5, edge, edge + 0.5, edge + 1]), 60000];
    for (const flightType of FLIGHT_TYPES) {
      for (const origin of ORIGINS) {
        expect(outcome(() => server.getVatRate(flightType, origin, 'Flugzeug')))
          .toEqual(outcome(() => client.getVatRate(flightType, origin, 'Flugzeug')));
        for (const mtow of mtows) {
          expect(outcome(() => server.getLandingFee(mtow, flightType, origin, 'Flugzeug')))
            .toEqual(outcome(() => client.getLandingFee(mtow, flightType, origin, 'Flugzeug')));
          expect(outcome(() => server.getGoAroundFee(mtow, flightType, origin, 'Flugzeug')))
            .toEqual(outcome(() => client.getGoAroundFee(mtow, flightType, origin, 'Flugzeug')));
        }
      }
    }
  });
});
