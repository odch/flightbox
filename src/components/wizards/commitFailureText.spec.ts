import { failureFieldLabels } from './commitFailureText';

// The keys, marked, so a test sees which text was asked for
const t = (key: string) => `<${key}>`;

describe('components', () => {
  describe('wizards', () => {
    describe('failureFieldLabels', () => {
      it('names the runway of a departure and of an arrival', () => {
        expect(failureFieldLabels(['runway'], 'departure', t)).toEqual(['<validate.runwayDeparture>']);
        expect(failureFieldLabels(['runway'], 'arrival', t)).toEqual(['<validate.runwayArrival>']);
      });

      it('names the location of a departure and of an arrival', () => {
        expect(failureFieldLabels(['location'], 'departure', t)).toEqual(['<validate.locationDeparture>']);
        expect(failureFieldLabels(['location'], 'arrival', t)).toEqual(['<validate.locationArrival>']);
      });

      it('names the date for the date and time', () => {
        expect(failureFieldLabels(['dateTime'], 'departure', t)).toEqual(['<validate.date>']);
      });

      it('uses the help text of every field the wizard checks', () => {
        const fields = [
          'immatriculation', 'aircraftType', 'mtow', 'aircraftCategory', 'lastname', 'firstname',
          'email', 'phone', 'duration', 'flightType', 'departureRoute', 'arrivalRoute',
          'landingCount',
        ];

        expect(failureFieldLabels(fields, 'departure', t))
          .toEqual(fields.map(field => `<validate.${field}>`));
      });

      it('gives other fields by their name, cut at the first dot', () => {
        expect(failureFieldLabels(['anonymized', 'paymentMethod.method', 'passengerCount'], 'arrival', t))
          .toEqual(['anonymized', 'paymentMethod', 'passengerCount']);
      });

      it('names every field once, in the order given', () => {
        expect(failureFieldLabels(
          ['flightType', 'paymentMethod.method', 'runway', 'paymentMethod.amount', 'flightType', 'runway'],
          'departure',
          t,
        )).toEqual(['<validate.flightType>', 'paymentMethod', '<validate.runwayDeparture>']);
      });

      it('gives nothing for no fields', () => {
        expect(failureFieldLabels([], 'departure', t)).toEqual([]);
      });
    });
  });
});
