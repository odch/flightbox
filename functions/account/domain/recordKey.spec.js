'use strict';

const { isRecordKey } = require('./recordKey');

describe('functions', () => {
  describe('account/domain/recordKey', () => {
    it.each([['alice-uid'], ['guest'], ['kiosk'], ['Ab3_xY-9'], ['login:abc'], ['a b'], ['ü']])(
      'accepts %p as a key',
      value => {
        expect(isRecordKey(value)).toBe(true);
      },
    );

    it.each([['.'], ['#'], ['$'], ['['], [']'], ['/']])('refuses a key with %p', character => {
      expect(isRecordKey(`alice${character}uid`)).toBe(false);
      expect(isRecordKey(character)).toBe(false);
    });

    it('refuses the empty string', () => {
      expect(isRecordKey('')).toBe(false);
    });

    it.each([[null], [undefined], [42], [true], [{}], [['alice-uid']]])('refuses the non-string %p', value => {
      expect(isRecordKey(value)).toBe(false);
    });
  });
});
