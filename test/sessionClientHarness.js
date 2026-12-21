// Test helper (FA5): loads the web app's modules in a given auth mode
// (test/authMode.js) with the fake functions of test/fakeSessionApi.js
// as fetch, and removes the 'storage' listeners each load added, so a
// module of an earlier spec does not hear the events of a later one.
//
// Each load is a fresh module registry: two loads are two tabs of one
// browser (they share localStorage, as tabs do; sessionStorage is shared
// here too, which a browser does not, so the specs only send storage
// events of localStorage between them).

const { setAuthMode } = require('./authMode');
const { createFakeSessionApi, PROJECT_ID } = require('./fakeSessionApi');

function createHarness() {
  const listeners = [];
  const originalAdd = window.addEventListener;
  let api;

  const setUp = () => {
    localStorage.clear();
    sessionStorage.clear();
    api = createFakeSessionApi();
    global.fetch = api.fetch;
    global.__FIREBASE_PROJECT_ID__ = PROJECT_ID;
    global.__FIREBASE_API_KEY__ = 'test-api-key';
    window.addEventListener = function (type, listener, options) {
      listeners.push([type, listener, options]);
      return originalAdd.call(this, type, listener, options);
    };
    return api;
  };

  const tearDown = () => {
    listeners.splice(0).forEach(([type, listener, options]) => window.removeEventListener(type, listener, options));
    window.addEventListener = originalAdd;
  };

  // A fresh registry in `mode`: what `load()` returns; `load` requires
  // with the spec's own require, e.g. () => require('./firebase')
  const loadIn = (mode, load) => {
    setAuthMode(mode);
    let loaded;
    jest.isolateModules(() => {
      loaded = load();
    });
    return loaded;
  };

  return { setUp, tearDown, loadIn, api: () => api };
}

// Lets the pending promises and timers of 0 ms run
async function settle(rounds = 10) {
  for (let i = 0; i < rounds; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

// Whether any value in `storage` holds `token`
function holds(storage, token) {
  for (let i = 0; i < storage.length; i += 1) {
    const value = storage.getItem(storage.key(i));
    if (typeof value === 'string' && value.includes(token)) {
      return true;
    }
  }
  return false;
}

// The keys of `storage` whose value changed between two snapshots
const snapshot = storage => {
  const values = {};
  for (let i = 0; i < storage.length; i += 1) {
    values[storage.key(i)] = storage.getItem(storage.key(i));
  }
  return values;
};

const changedKeys = (before, after) => Array.from(new Set([...Object.keys(before), ...Object.keys(after)]))
  .filter(key => before[key] !== after[key]);

// The event another tab's change of `key` fires in this one
function storageEventOf(key, oldValue, newValue) {
  return new StorageEvent('storage', { key, oldValue, newValue, storageArea: localStorage, url: window.location.href });
}

module.exports = { createHarness, settle, holds, snapshot, changedKeys, storageEventOf };
