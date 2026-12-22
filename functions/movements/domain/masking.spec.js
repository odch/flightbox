/** @jest-environment node */
'use strict';

const { maskEmail, maskPhone, maskText } = require('./masking');
const domain = require('./index');

describe('functions', () => {
  describe('movements/domain/masking', () => {
    describe('maskText', () => {
      it('leaves empty values as they are', () => {
        expect(maskText(null)).toBeNull();
        expect(maskText(undefined)).toBeUndefined();
        expect(maskText('')).toBe('');
      });

      it('masks text of one or two characters wholly', () => {
        expect(maskText('a')).toBe('*');
        expect(maskText('ab')).toBe('**');
      });

      it('keeps the first and the last character of longer text', () => {
        expect(maskText('abc')).toBe('a*c');
        expect(maskText('hello')).toBe('h***o');
      });
    });

    describe('maskEmail', () => {
      it('leaves empty values as they are', () => {
        expect(maskEmail(null)).toBeNull();
        expect(maskEmail(undefined)).toBeUndefined();
        expect(maskEmail('')).toBe('');
      });

      it('masks the local part and the domain name, keeping the top-level domain', () => {
        expect(maskEmail('test@example.com')).toBe('t**t@e*****e.com');
        expect(maskEmail('hans.muster@example.com')).toBe('h*********r@e*****e.com');
        expect(maskEmail('john@example.com')).toBe('j**n@e*****e.com');
      });

      it('masks parts of one or two characters wholly', () => {
        expect(maskEmail('ab@cd.ef')).toBe('**@**.ef');
        expect(maskEmail('a@example.com')).toBe('*@e*****e.com');
      });

      it('masks text without @ as text', () => {
        expect(maskEmail('hello')).toBe('h***o');
        expect(maskEmail('ab')).toBe('**');
      });

      it('keeps the quirks of the app: no dot gives .undefined, a sub-domain drops the rest', () => {
        expect(maskEmail('a@b')).toBe('*@*.undefined');
        expect(maskEmail('pilot@localhost')).toBe('p***t@l*******t.undefined');
        expect(maskEmail('x@mail.example.co.uk')).toBe('*@m**l.example');
        expect(maskEmail('@example.com')).toBe('@e*****e.com');
        expect(maskEmail('a@b@c.d')).toBe('*@*.undefined');
      });

      it('changes nothing when masking again', () => {
        [
          'test@example.com', 'hans.muster@example.com', 'ab@cd.ef', 'a@b', 'x@mail.example.co.uk', 'hello',
          'pilot@localhost',
        ].forEach(email => {
          const masked = maskEmail(email);
          expect([email, maskEmail(masked)]).toEqual([email, masked]);
        });
      });
    });

    describe('maskPhone', () => {
      it('leaves empty values as they are', () => {
        expect(maskPhone(null)).toBeNull();
        expect(maskPhone(undefined)).toBeUndefined();
        expect(maskPhone('')).toBe('');
      });

      it('keeps the last two characters', () => {
        expect(maskPhone('0790000000')).toBe('********00');
        expect(maskPhone('0791234567')).toBe('********67');
        expect(maskPhone('+41 79 123 45 67')).toBe('**************67');
        expect(maskPhone('1234')).toBe('**34');
        expect(maskPhone('12')).toBe('12');
      });

      it('masks a phone of one character wholly instead of failing', () => {
        expect(maskPhone('5')).toBe('*');
      });

      it('changes nothing when masking again', () => {
        ['0790000000', '+41 79 123 45 67', '1234', '12'].forEach(phone => {
          const masked = maskPhone(phone);
          expect([phone, maskPhone(masked)]).toEqual([phone, masked]);
        });
      });
    });

    it('is re-exported by the domain', () => {
      expect(domain.maskEmail).toBe(maskEmail);
      expect(domain.maskPhone).toBe(maskPhone);
      expect(domain.maskText).toBe(maskText);
    });
  });
});
