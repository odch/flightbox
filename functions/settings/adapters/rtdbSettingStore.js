'use strict';

const { getDatabase } = require('firebase-admin/database');

// The nodes below /settings that the settings API reads and writes (Admin
// SDK). The database rules lock them for clients, which go through the API.
const SETTINGS_PATH = '/settings';

// Node names come from the domain's fixed tables, never from requests: a
// name, or a name and one below it (aircrafts/club)
const NODE_PATTERN = /^[A-Za-z]+(\/[A-Za-z]+)?$/;

function pathOf(node) {
  if (!NODE_PATTERN.test(node)) {
    throw new Error(`Not a settings node: ${node}`);
  }
  return `${SETTINGS_PATH}/${node}`;
}

function createRtdbSettingStore({ db = getDatabase } = {}) {
  const ref = node => db().ref(pathOf(node));
  return {
    // The stored value as it is (null if none), checked by the callers
    async load(node) {
      const snapshot = await ref(node).once('value');
      return snapshot.val();
    },
    // null removes the value
    async save(node, value) {
      await ref(node).set(value);
    },
    // Several values at once ({<node>: value}), all or none
    async saveAll(values) {
      const updates = Object.fromEntries(Object.entries(values)
        .map(([node, value]) => [pathOf(node), value]));
      await db().ref().update(updates);
    },
    // Applies `change(current)` in a transaction; `change` must be total
    // (it may first be called with a stale or empty value). Resolves with
    // the value stored afterwards.
    async change(node, change) {
      const { snapshot } = await ref(node).transaction(current => change(current));
      return snapshot.val();
    },
  };
}

module.exports = { createRtdbSettingStore, SETTINGS_PATH };
