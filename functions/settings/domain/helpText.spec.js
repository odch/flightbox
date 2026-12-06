/** @jest-environment node */
'use strict';

const { MAX_HELP_TEXT_LENGTH, helpTextOf, helpTextFromStore } = require('./helpText');

const invalid = reason => ({ validationErrors: [{ field: 'text', reason }] });

describe('functions', () => {
  describe('settings/domain/helpText', () => {
    describe('helpTextOf', () => {
      it('takes the text, trimmed', () => {
        expect(helpTextOf({ text: '  Fragen? Tel. 079 123 45 67\n' })).toEqual({ text: 'Fragen? Tel. 079 123 45 67' });
      });

      it('keeps the line breaks inside, as \\n', () => {
        expect(helpTextOf({ text: 'Erste Zeile\r\nZweite Zeile\rDritte\n\nVierte' }))
          .toEqual({ text: 'Erste Zeile\nZweite Zeile\nDritte\n\nVierte' });
      });

      it('removes the text for null or an empty text', () => {
        expect(helpTextOf({ text: null })).toEqual({ text: null });
        expect(helpTextOf({ text: '' })).toEqual({ text: null });
        expect(helpTextOf({ text: ' \n\t ' })).toEqual({ text: null });
      });

      it('takes a text of the largest length', () => {
        const text = 'x'.repeat(MAX_HELP_TEXT_LENGTH);
        expect(helpTextOf({ text: ` ${text} ` })).toEqual({ text });
      });

      it('refuses a longer text', () => {
        expect(helpTextOf({ text: 'x'.repeat(MAX_HELP_TEXT_LENGTH + 1) })).toEqual(invalid('too-long'));
      });

      it('needs the text, also to remove it', () => {
        expect(helpTextOf({})).toEqual(invalid('required'));
        expect(helpTextOf({ txt: 'Hallo' })).toEqual(invalid('required'));
      });

      it('refuses anything but a string or null', () => {
        [undefined, 1, true, ['Hallo'], { de: 'Hallo' }].forEach(text => {
          expect(helpTextOf({ text })).toEqual(invalid('not-a-string'));
        });
      });
    });

    describe('helpTextFromStore', () => {
      it('is the stored text, trimmed', () => {
        expect(helpTextFromStore(' Hallo\nWelt ')).toBe('Hallo\nWelt');
      });

      it('is null without a text', () => {
        [null, undefined, '', '  ', 42, { text: 'Hallo' }].forEach(stored => {
          expect(helpTextFromStore(stored)).toBeNull();
        });
      });

      it('cuts a longer text to the limit', () => {
        expect(helpTextFromStore('x'.repeat(MAX_HELP_TEXT_LENGTH + 5))).toBe('x'.repeat(MAX_HELP_TEXT_LENGTH));
      });
    });
  });
});
