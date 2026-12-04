import {
  getPassengerCountConfirmationThreshold,
  needsPassengerCountConfirmation,
  toPassengerCount
} from './passengerCount';

describe('util', () => {
  describe('passengerCount', () => {
    afterEach(() => {
      delete (global as any).__CONF__;
    });

    describe('toPassengerCount', () => {
      it('takes numbers', () => {
        expect(toPassengerCount(0)).toBe(0);
        expect(toPassengerCount(22)).toBe(22);
      });

      it('takes strings of digits', () => {
        expect(toPassengerCount('22')).toBe(22);
        expect(toPassengerCount('0')).toBe(0);
      });

      it('is undefined for anything else', () => {
        [undefined, null, '', ' 2', '2a', 'abc', NaN, Infinity, {}, true].forEach(value => {
          expect(toPassengerCount(value)).toBeUndefined();
        });
      });
    });

    describe('getPassengerCountConfirmationThreshold', () => {
      it('is the number of the project config', () => {
        (global as any).__CONF__ = {confirmPassengerCountAbove: 10};
        expect(getPassengerCountConfirmationThreshold()).toBe(10);
      });

      it('may be 0', () => {
        (global as any).__CONF__ = {confirmPassengerCountAbove: 0};
        expect(getPassengerCountConfirmationThreshold()).toBe(0);
      });

      it('is undefined where the project config sets none', () => {
        (global as any).__CONF__ = {};
        expect(getPassengerCountConfirmationThreshold()).toBeUndefined();
      });

      it('is undefined without a project config', () => {
        expect(getPassengerCountConfirmationThreshold()).toBeUndefined();
      });

      it('is undefined for anything but a number of 0 or more', () => {
        ['10', null, true, -1, NaN].forEach(value => {
          (global as any).__CONF__ = {confirmPassengerCountAbove: value};
          expect(getPassengerCountConfirmationThreshold()).toBeUndefined();
        });
      });
    });

    describe('needsPassengerCountConfirmation', () => {
      it('asks above the threshold', () => {
        expect(needsPassengerCountConfirmation(11, 10)).toBe(true);
        expect(needsPassengerCountConfirmation(22, 10)).toBe(true);
      });

      it('does not ask up to the threshold', () => {
        expect(needsPassengerCountConfirmation(10, 10)).toBe(false);
        expect(needsPassengerCountConfirmation(2, 10)).toBe(false);
        expect(needsPassengerCountConfirmation(0, 10)).toBe(false);
      });

      it('takes a count as a string of digits', () => {
        expect(needsPassengerCountConfirmation('22', 10)).toBe(true);
        expect(needsPassengerCountConfirmation('2', 10)).toBe(false);
      });

      it('does not ask without a count', () => {
        [undefined, null, '', 'abc'].forEach(value => {
          expect(needsPassengerCountConfirmation(value, 10)).toBe(false);
        });
      });

      it('takes the threshold of the project config by default', () => {
        (global as any).__CONF__ = {confirmPassengerCountAbove: 10};
        expect(needsPassengerCountConfirmation(11)).toBe(true);
        expect(needsPassengerCountConfirmation(10)).toBe(false);
      });

      it('never asks where the project config sets no threshold', () => {
        (global as any).__CONF__ = {};
        expect(needsPassengerCountConfirmation(316)).toBe(false);
      });

      it('never asks without a project config', () => {
        expect(needsPassengerCountConfirmation(316)).toBe(false);
      });
    });
  });
});
