'use strict';

// Minimal fetch fakes: responses with a `headers.get`, `json`, `text` and a
// body that is an array or async generator of Buffers (no web streams).

function response(status, { body = [], json, text, headers = {} } = {}) {
  const lower = {};
  Object.keys(headers).forEach(key => {
    lower[key.toLowerCase()] = String(headers[key]);
  });
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: name => (name.toLowerCase() in lower ? lower[name.toLowerCase()] : null) },
    body,
    json: async () => (json !== undefined ? json : JSON.parse(text)),
    text: async () => (text !== undefined ? text : JSON.stringify(json)),
  };
}

// Async generator over `chunks` that throws after `failAfter` bytes.
async function* failingBody(chunks, failAfter, message = 'socket hang up') {
  let sent = 0;
  for (const chunk of chunks) {
    if (sent + chunk.length > failAfter) {
      const head = chunk.subarray(0, failAfter - sent);
      if (head.length > 0) {
        yield head;
      }
      throw new Error(message);
    }
    sent += chunk.length;
    yield chunk;
  }
}

// fetch(url, init) that records every call and answers with `handler`.
function recordingFetch(handler) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  fetch.calls = calls;
  return fetch;
}

module.exports = { response, failingBody, recordingFetch };
