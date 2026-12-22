'use strict';

const crypto = require('crypto');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { bearerToken, credentialsInUrl } = require('./apiKeyAuth');
const { AUTH_MODES, requireAuthMode } = require('./http/authMode');
const { isWellFormedToken } = require('../sessions/domain/sessionToken');

// Service tokens are random secrets of Flightbox's own jobs (e.g. the
// movement detection job), not API keys of the "API-Zugriff" tab: admins
// neither see nor manage them. The database holds only the token's SHA-256
// at `path` ({sha256: <64 hex>}), set by hand by the maintainer (see
// projects/Configuration.md); the database rules deny clients any access to
// it. Changing the hash rotates the token without a deploy.
const MIN_TOKEN_LENGTH = 32;
const SHA256_HEX = /^[0-9a-f]{64}$/;

// Constant-time comparison of the token's SHA-256 with the stored one.
function tokenMatches(token, storedHash) {
  if (typeof token !== 'string' || token.length < MIN_TOKEN_LENGTH) {
    return false;
  }
  if (typeof storedHash !== 'string' || !SHA256_HEX.test(storedHash)) {
    return false;
  }
  const actual = crypto.createHash('sha256').update(token, 'utf8').digest();
  return crypto.timingSafeEqual(actual, Buffer.from(storedHash, 'hex'));
}

// Firebase ID tokens are JWTs (three dot-separated parts); service tokens
// never contain a dot.
const isJwt = token => token.split('.').length === 3;

/**
 * For routes that a Flightbox job calls with its service token
 * (Authorization: Bearer <token>) and admins with their Firebase ID token.
 * On success with the service token, req.serviceCaller is `name`.
 * `legacyAuth`: the middlewares of fbAuth.js createFbAuth (required), whose
 * fbAdminAuth checks the admins and whose authMode says how, so the two
 * never disagree.
 *
 * Under firebaseAuth: false (authMode 'session') admins call with an
 * instance session, whose token has no dot either: a bearer that is not
 * the service token but has the shape of a session token goes to
 * fbAdminAuth instead of a 401. Any other bearer is refused as in Firebase
 * mode (401 invalid_token), so a job's wrong token looks the same.
 */
function serviceTokenOrAdminAuth(path, name, { db = getDatabase, legacyAuth } = {}) {
  if (!legacyAuth || typeof legacyAuth.fbAdminAuth !== 'function') {
    throw new Error('serviceTokenOrAdminAuth needs legacyAuth (fbAuth.js createFbAuth)');
  }
  const authMode = requireAuthMode(legacyAuth.authMode, 'serviceTokenOrAdminAuth');
  const adminAuth = legacyAuth.fbAdminAuth;
  return async (req, res, next) => {
    if (credentialsInUrl(req.query)) {
      return res.status(400).send({
        error: 'credentials_in_url',
        message: 'Send the token in the Authorization header, not in the URL',
      });
    }

    const token = bearerToken(req.headers.authorization);
    if (token === null || isJwt(token)) {
      return adminAuth(req, res, next);
    }

    let stored;
    try {
      stored = (await db().ref(path).once('value')).val();
    } catch (e) {
      logger.error('Service token check failed', e);
      return res.status(500).send({ error: 'internal_error' });
    }

    if (!tokenMatches(token, stored && stored.sha256)) {
      if (authMode === AUTH_MODES.SESSION && isWellFormedToken(token)) {
        return adminAuth(req, res, next);
      }
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      return res.status(401).send({ error: 'invalid_token' });
    }
    req.serviceCaller = name;
    return next();
  };
}

module.exports = { serviceTokenOrAdminAuth, tokenMatches, MIN_TOKEN_LENGTH };
