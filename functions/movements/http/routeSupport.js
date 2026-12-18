'use strict';

const { ApiError } = require('../../api/http/errors');
const { isJsonObject, invalidBody } = require('../../api/http/jsonBody');
const { buildMovementPolicy } = require('../domain');

// What the movement routes (movementRoutes.js) and the payment routes
// (arrivalPaymentRoutes.js) share: the key check, the body limits and the
// lazily built policy. A module of its own, so neither requires the other.

// The characters of push keys (-0-9A-Za-z_). Anything else is no key the app
// creates, so no movement this API knows.
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;

// A movement is a few KB. Cloud Functions parses bodies of up to 1 GB
// itself before these routes run, so the limits are checked here as well.
const BODY_LIMIT_BYTES = 64 * 1024;

// No movement field nests deeper than paymentMethod (level 2), and a
// movement has about 40 fields. Bounding both keeps the domain's recursive
// checks safe and the list of validation errors short.
const MAX_BODY_DEPTH = 8;
const MAX_BODY_FIELDS = 100;

function movementKeyOf(req) {
  const { key } = req.params;
  if (!MOVEMENT_KEY.test(key)) {
    throw new ApiError('not-found', 'Movement not found', { reason: 'not-found' });
  }
  return key;
}

const isObject = value => value !== null && typeof value === 'object';

// Walks level by level, without recursion, so a deeply nested body cannot
// exhaust the stack here either.
function isNestedDeeperThan(value, maxDepth) {
  let level = [value];
  let depth = 0;
  while (level.length > 0) {
    depth += 1;
    if (depth > maxDepth) {
      return true;
    }
    level = level.flatMap(object => Object.values(object).filter(isObject));
  }
  return false;
}

function inputOf(req) {
  const { body } = req;
  if (!isJsonObject(body)) {
    throw invalidBody('The body must be a JSON object');
  }
  if (Object.keys(body).length > MAX_BODY_FIELDS) {
    throw invalidBody('The body has too many fields');
  }
  if (isNestedDeeperThan(body, MAX_BODY_DEPTH)) {
    throw invalidBody('The body is nested too deeply');
  }
  return body;
}

// Built on first use: a config without the policy fields must not break
// loading the api function, only these routes (500, logged).
function lazyPolicy(config) {
  let policy;
  return () => {
    if (!policy) {
      policy = buildMovementPolicy(config);
    }
    return policy;
  };
}

module.exports = {
  lazyPolicy,
  movementKeyOf,
  inputOf,
  isNestedDeeperThan,
  MOVEMENT_KEY,
  BODY_LIMIT_BYTES,
  MAX_BODY_FIELDS,
  MAX_BODY_DEPTH,
};
