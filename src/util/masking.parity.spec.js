// Parity: the movement list API masks the contact data of others where the
// project masks it (functions/movements/domain/masking.js); the app masks
// again (MovementDetails). The server must mask exactly as the app does, and
// masking an already masked value again must change nothing.
const server = require('../../functions/movements/domain/masking');
const { maskEmail, maskPhone, maskText } = require('./masking');

const EMAILS = [
  'test@example.com',
  'pilot@example.com',
  'max.muster@flugplatz.ch',
  'a@b.ch',
  'ab@cd.ch',
  'abc@x.ch',
  // sub-domains: the app keeps only the second part (drops the rest)
  'pilot@mail.example.co.uk',
  // no dot in the domain: the app appends ".undefined"
  'pilot@localhost',
  // no @: masked as plain text
  'no-at-sign',
  '@example.com',
  'pilot@',
  '',
  null,
  undefined,
];

const PHONES = [
  '0790000000',
  '+41 79 123 45 67',
  '12',
  '1',
  '',
  null,
  undefined,
];

const TEXTS = ['', 'a', 'ab', 'abc', 'Muster', null, undefined];

describe('util', () => {
  describe('masking (parity with the functions)', () => {
    it.each(EMAILS)('masks the e-mail %p as the app does', email => {
      expect(server.maskEmail(email)).toEqual(maskEmail(email));
    });

    it.each(EMAILS)('leaves the e-mail %p unchanged when the app masks it again', email => {
      const masked = server.maskEmail(email);
      expect(maskEmail(masked)).toEqual(masked);
    });

    it.each(PHONES)('masks the phone %p as the app does', phone => {
      expect(server.maskPhone(phone)).toEqual(maskPhone(phone));
    });

    it.each(PHONES)('leaves the phone %p unchanged when the app masks it again', phone => {
      const masked = server.maskPhone(phone);
      expect(maskPhone(masked)).toEqual(masked);
    });

    it.each(TEXTS)('masks the text %p as the app does', text => {
      expect(server.maskText(text)).toEqual(maskText(text));
    });

    it('masks the address and phone of the Cypress pilot as the spec expects', () => {
      expect(server.maskEmail('test@example.com')).toEqual('t**t@e*****e.com');
      expect(server.maskPhone('0790000000')).toEqual('********00');
    });
  });
});
