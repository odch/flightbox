import {splitContacts} from './contactLinks';

const text = (value: string) => ({type: 'text', text: value});
const email = (value: string) => ({type: 'email', text: value, href: `mailto:${value}`});
const phone = (value: string, href: string) => ({type: 'phone', text: value, href});

describe('util', () => {
  describe('contactLinks', () => {
    describe('splitContacts', () => {
      it('keeps a text without contacts as it is', () => {
        expect(splitContacts('Willkommen in Langenthal!\nGute Landung.'))
          .toEqual([text('Willkommen in Langenthal!\nGute Landung.')]);
      });

      it('is empty for an empty text', () => {
        expect(splitContacts('')).toEqual([]);
      });

      it('finds e-mail addresses', () => {
        expect(splitContacts('Fragen an support@flugplatz.ch.')).toEqual([
          text('Fragen an '),
          email('support@flugplatz.ch'),
          text('.'),
        ]);
        expect(splitContacts('(max.muster+app@mail.flugplatz-lspl.ch)')).toEqual([
          text('('),
          email('max.muster+app@mail.flugplatz-lspl.ch'),
          text(')'),
        ]);
      });

      it.each([
        ['079 123 45 67', 'tel:0791234567'],
        ['0791234567', 'tel:0791234567'],
        ['079/123 45 67', 'tel:0791234567'],
        ['079-123-45-67', 'tel:0791234567'],
        ['062 922 11 33', 'tel:0629221133'],
        ['+41 79 123 45 67', 'tel:+41791234567'],
        ['+41791234567', 'tel:+41791234567'],
        ['+41 (0)79 123 45 67', 'tel:+41791234567'],
        ['+41(0)79 123 45 67', 'tel:+41791234567'],
        ['0041 79 123 45 67', 'tel:0041791234567'],
        ['079 123 45 67', 'tel:0791234567'],
        ['+49 30 1234567', 'tel:+49301234567'],
      ])('finds the phone number %s', (number, href) => {
        expect(splitContacts(`Tel. ${number}, Mo-Fr`)).toEqual([
          text('Tel. '),
          phone(number, href),
          text(', Mo-Fr'),
        ]);
      });

      it('finds a phone number at the start, at the end and on a line of its own', () => {
        expect(splitContacts('079 123 45 67')).toEqual([phone('079 123 45 67', 'tel:0791234567')]);
        expect(splitContacts('Kontakt:\n079 123 45 67\nsupport@flugplatz.ch')).toEqual([
          text('Kontakt:\n'),
          phone('079 123 45 67', 'tel:0791234567'),
          text('\n'),
          email('support@flugplatz.ch'),
        ]);
      });

      it('finds several contacts apart', () => {
        expect(splitContacts('079 123 45 67 / 062 922 11 33 oder info@lspl.ch, a@b.ch')).toEqual([
          phone('079 123 45 67', 'tel:0791234567'),
          text(' / '),
          phone('062 922 11 33', 'tel:0629221133'),
          text(' oder '),
          email('info@lspl.ch'),
          text(', '),
          email('a@b.ch'),
        ]);
      });

      it.each([
        ['a date', 'Ab 01.12.2026 08:00 geöffnet'],
        ['a date with hyphens', 'Am 2026-12-04 geschlossen'],
        ['opening hours', 'Mo-Fr 08:00-12:00 und 13:30-17:00'],
        ['a frequency', 'Funk 120.075 MHz'],
        ['a short number', 'Notruf 1414 oder 117'],
        ['digits of a word', 'Code A0791234567'],
        ['too many digits', 'IBAN CH93 0076 2011 6238 5295 7'],
        ['too few digits', 'Piste 06/24, 0800 1234'],
      ])('finds no phone number in %s', (_, value) => {
        expect(splitContacts(value)).toEqual([text(value)]);
      });

      it('leaves the digits of an e-mail address in it', () => {
        expect(splitContacts('0791234567@sms.example.ch')).toEqual([email('0791234567@sms.example.ch')]);
      });
    });
  });
});
