'use strict';

/**
 * A request for a session the domain refuses (domain/session.js REASONS).
 * The message names the reason only, never the e-mail or sub asked for.
 */
class InvalidSessionRequest extends Error {
  constructor(reason) {
    super(`invalid session request: ${reason}`);
    this.name = 'InvalidSessionRequest';
    this.reason = reason;
  }
}

module.exports = { InvalidSessionRequest };
