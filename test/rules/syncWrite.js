'use strict';

// A REST write to the emulator, as its owner, that blocks the calling
// thread until the database took it: the request runs in a worker thread
// while the caller waits on a shared buffer (Atomics.wait). The parity
// runs use it inside a transaction's update function, which is
// synchronous, to change the stored movement after an attempt was decided
// and before the Admin SDK sends it (movementApiWriteParity.rules.js).

const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const PENDING = 0;
const DONE = 1;
const FAILED = 2;
const WAIT_MS = 60000;

if (!isMainThread && workerData && workerData.syncWrite === true) {
  // Required here only: the worker's own module instance.
  const { request, OWNER } = require('./emulatorWrites');
  const signal = new Int32Array(workerData.buffer);
  parentPort.on('message', async ({ namespace, method, path, body }) => {
    let status = DONE;
    try {
      await request(namespace, method, path, body, OWNER);
    } catch (e) {
      status = FAILED;
      process.stderr.write(`syncWrite: ${e.message}\n`);
    }
    Atomics.store(signal, 0, status);
    Atomics.notify(signal, 0);
  });
}

/**
 * Resolves, once the worker runs, with {write(namespace, method, path,
 * body), close()}. write() returns when the emulator answered 200 and
 * throws otherwise (or after WAIT_MS).
 */
async function createSyncWriter() {
  const buffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const signal = new Int32Array(buffer);
  const worker = new Worker(__filename, { workerData: { syncWrite: true, buffer } });
  await new Promise((resolve, reject) => {
    worker.once('online', resolve);
    worker.once('error', reject);
  });
  return {
    write(namespace, method, path, body) {
      Atomics.store(signal, 0, PENDING);
      worker.postMessage({ namespace, method, path, body });
      if (Atomics.wait(signal, 0, PENDING, WAIT_MS) === 'timed-out') {
        throw new Error(`${method} ${path} in ${namespace}: no answer within ${WAIT_MS / 1000} s`);
      }
      if (Atomics.load(signal, 0) !== DONE) {
        throw new Error(`${method} ${path} in ${namespace} failed`);
      }
    },
    close: () => worker.terminate(),
  };
}

module.exports = { createSyncWriter };
