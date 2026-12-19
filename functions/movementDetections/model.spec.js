/** @jest-environment node */
'use strict';

const { DETECTION_ID_RE, MOVEMENT_KEY_RE, detectionId } = require('./model');

// The patterns the action route checks its input with, shared with the
// views of the operator check.
describe('functions', () => {
  describe('movementDetections/model', () => {
    describe('DETECTION_ID_RE', () => {
      it.each([
        [detectionId('adsb', 'icao', '4b1a2c', 'takeoff', 1784000000)],
        [detectionId('ogn', 'flarm', 'dd0001', 'touch_and_go', 1784000000)],
        ['adsb_icao_4b0001_L_29712400_1'],
      ])('accepts %s', id => {
        expect(DETECTION_ID_RE.test(id)).toBe(true);
      });

      it.each([
        ['adsb_icao_4B0001_T_1'],
        ['adsb_icao_4b001_T_1'],
        ['adsb_icao_4b0001_X_1'],
        ['adsb-icao-4b0001-T-1'],
        ['d_adsb_icao_4b0001_T_1'],
        ['adsb_icao_4b0001_T_1/x'],
        [''],
      ])('refuses %p', id => {
        expect(DETECTION_ID_RE.test(id)).toBe(false);
      });
    });

    describe('MOVEMENT_KEY_RE', () => {
      it.each([['-Nabc_123'], ['d1'], ['k'.repeat(64)]])('accepts %s', key => {
        expect(MOVEMENT_KEY_RE.test(key)).toBe(true);
      });

      it.each([['k'.repeat(65)], ['a/b'], ['a.b'], ['a b'], ['']])('refuses %p', key => {
        expect(MOVEMENT_KEY_RE.test(key)).toBe(false);
      });
    });
  });
});
