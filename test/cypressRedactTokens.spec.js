import { redactTokens, redactErrorTokens } from '../cypress/support/redactTokens';

const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJmb28ifQ.c2lnbmF0dXJlLXBhcnQ_-1';

describe('cypress', () => {
  describe('redactTokens', () => {
    it('removes a token from the query of a URL', () => {
      const text = `cy.request() failed trying to load:\n\n`
        + `https://db.example.app/settings/lock.json?auth=${TOKEN}\n`;

      const redacted = redactTokens(text);

      expect(redacted).not.toContain(TOKEN);
      expect(redacted).toContain('https://db.example.app/settings/lock.json?auth=<token>\n');
    });

    it('removes every token, also outside of URLs', () => {
      const redacted = redactTokens(`qs: { auth: '${TOKEN}' } and "${TOKEN}"`);

      expect(redacted).toBe(`qs: { auth: '<token>' } and "<token>"`);
    });

    it('keeps text without a token', () => {
      expect(redactTokens('GET settings/lock: 401')).toBe('GET settings/lock: 401');
    });

    it('returns anything but a string unchanged', () => {
      expect(redactTokens(undefined)).toBeUndefined();
      expect(redactTokens(null)).toBeNull();
    });
  });

  describe('redactErrorTokens', () => {
    it('removes the token from the message and the stack in place', () => {
      const error = new Error(`timed out: https://db.example.app/x.json?auth=${TOKEN}`);
      error.stack = `Error: ${error.message}\n    at request`;

      const result = redactErrorTokens(error);

      expect(result).toBe(error);
      expect(error.message).toBe('timed out: https://db.example.app/x.json?auth=<token>');
      expect(error.stack).toBe(
        'Error: timed out: https://db.example.app/x.json?auth=<token>\n    at request');
    });

    it('accepts an error without a stack and a value that is no object', () => {
      const error = { message: `auth=${TOKEN}` };

      expect(redactErrorTokens(error).message).toBe('auth=<token>');
      expect(error).not.toHaveProperty('stack');
      expect(redactErrorTokens('text')).toBe('text');
    });
  });
});
