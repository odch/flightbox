'use strict';

// Uploads one payload to the Flightbox API. The job runs in public GitHub
// Actions logs, so only counts are logged: never the key, the detections or
// anything else the response might contain.

const RETRY_DELAYS_MS = [10000, 30000];
const LOGGED_FIELDS = ['stored', 'carried', 'superseded', 'removed'];

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function getHeader(res, name) {
  if (!res.headers) {
    return null;
  }
  if (typeof res.headers.get === 'function') {
    return res.headers.get(name);
  }
  const key = Object.keys(res.headers).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? null : res.headers[key];
}

async function readJson(res) {
  try {
    return JSON.parse(await res.text());
  } catch (error) {
    return null;
  }
}

class PostError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PostError';
  }
}

const describeError = body => {
  if (!body || typeof body !== 'object') {
    return '';
  }
  return ['error', 'field', 'message']
    .filter(key => typeof body[key] === 'string')
    .map(key => `${key}=${JSON.stringify(body[key])}`)
    .join(' ');
};

/**
 * PUT ${baseUrl}/v1/movement-detections/<date>/<source>. Retries network
 * errors and 5xx (3 attempts). Returns {stored, carried, superseded, removed}.
 */
async function putDetections({ baseUrl, token, payload, fetch, sleep = defaultSleep, log = () => {} }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/v1/movement-detections/${payload.date}/${payload.source}`;
  const init = {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  };
  log(`PUT ${payload.date}/${payload.source}: ${payload.detections.length} detections`);
  for (let attempt = 1; ; attempt += 1) {
    let res;
    let failure;
    try {
      res = await fetch(url, init);
    } catch (error) {
      failure = `network error (${error.message})`;
    }
    if (res && res.status >= 500) {
      failure = `HTTP ${res.status}`;
    }
    if (failure) {
      if (attempt > RETRY_DELAYS_MS.length) {
        throw new PostError(`upload failed after ${attempt} attempts: ${failure}`);
      }
      log(`upload attempt ${attempt} failed: ${failure}; retrying`);
      await sleep(RETRY_DELAYS_MS[attempt - 1]);
      continue;
    }
    if (res.status === 429) {
      throw new PostError(`rate limited; retry after ${getHeader(res, 'retry-after') || 'unknown'}`);
    }
    const body = await readJson(res);
    if (res.status < 200 || res.status >= 300) {
      throw new PostError(`upload rejected: HTTP ${res.status} ${describeError(body)}`.trim());
    }
    const result = {};
    for (const key of LOGGED_FIELDS) {
      if (body && Number.isInteger(body[key])) {
        result[key] = body[key];
      }
    }
    log(`uploaded: ${LOGGED_FIELDS.filter(key => key in result).map(key => `${key}=${result[key]}`).join(' ')}`);
    return result;
  }
}

module.exports = { PostError, putDetections };
