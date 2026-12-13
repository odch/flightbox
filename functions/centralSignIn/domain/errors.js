'use strict';

/**
 * The login refused the sign-in, or answered something that does not prove
 * a pilot's verified address: answered 401 without details. Every other
 * error (the login or Firebase not reachable) is an internal one.
 */
class CentralSignInRejected extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'CentralSignInRejected';
  }
}

module.exports = { CentralSignInRejected };
