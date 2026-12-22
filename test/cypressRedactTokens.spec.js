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

    describe('session tokens (session mode)', () => {
      // 43 base64url characters, as functions/sessions/domain/sessionToken.js
      const SESSION = 'q3Vb_7-xKkP0aZ9mN2cR4tY6uW8eS1dF5gH7jL9nB0v';

      it('has a session token of the real shape', () => {
        expect(SESSION).toMatch(/^[A-Za-z0-9_-]{43}$/);
      });

      // cy.request with failOnStatusCode lists the request headers
      it('removes the token of a Bearer header', () => {
        const text = 'CypressError: cy.request() failed on:\n\nThe response we got was:\n\n'
          + `Status: 500\nHeaders: {\n  "authorization": "Bearer ${SESSION}"\n}`;

        const redacted = redactTokens(text);

        expect(redacted).not.toContain(SESSION);
        expect(redacted).toContain('"authorization": "Bearer <token>"');
      });

      it('removes a Bearer credential of any form', () => {
        expect(redactTokens('Authorization: bearer abc.DEF~1+/=')).toBe('Authorization: bearer <token>');
      });

      it('removes the token fields of a JSON body', () => {
        const body = `Body: {\n  "sessionToken": "${SESSION}",\n  "token": "guest-secret"\n}`;

        expect(redactTokens(body)).toBe('Body: {\n  "sessionToken": "<token>",\n  "token": "<token>"\n}');
      });

      it('removes a session token on its own', () => {
        expect(redactTokens(`kept ${SESSION} in localStorage`)).toBe('kept <token> in localStorage');
      });

      it('keeps words that are no 43-character run', () => {
        const text = 'cypress/integration/sessions/session_mode_spec.js:61 status 401';

        expect(redactTokens(text)).toBe(text);
      });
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
