'use strict';

const express = require('express');
const { ApiError, sendError } = require('./errors');

const invalidBody = message => new ApiError('invalid-argument', message, { reason: 'invalid-body' });

// Only what JSON.parse makes: not a Buffer (Cloud Functions parses any
// content type) nor another class instance.
function isJsonObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Middleware for routes that take a JSON body of at most `limit` bytes.
 * Under Cloud Functions the body arrives parsed (any content type, up to
 * 1 GB; req.rawBody holds the bytes) and the parser below does nothing, so
 * the content type and size are checked first. Elsewhere the parser reads
 * the body and enforces the limit itself. Errors go into the envelope.
 */
function jsonBody({ limit }) {
  const parse = express.json({ limit });
  return (req, res, next) => {
    if (!req.is('application/json')) {
      sendError(req, res, invalidBody('The body must be a JSON object'));
      return;
    }
    if (req.rawBody && req.rawBody.length > limit) {
      sendError(req, res, new ApiError('invalid-argument', 'Malformed request body', {
        reason: 'body-too-large',
      }));
      return;
    }
    parse(req, res, error => (error ? sendError(req, res, error) : next()));
  };
}

module.exports = { jsonBody, isJsonObject, invalidBody };
