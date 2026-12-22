/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
// The gate takes the shared-session uids from api/http/appAuth.js, which
// loads the Admin SDK auth module; never called here.
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const logger = require('firebase-functions/logger');
const { getDatabase } = require('firebase-admin/database');
const { requireOperatorCheckForActions } = require('./actionGate');
const { createFakeDb } = require('../testing/fakeDb');

// The legacy request of the POST actions route after fbAdminAuth
// (functions/api/fbAuth.js): uid and e-mail of the verified admin.
const request = (uid, email) => ({ fbUserId: uid, ...(email ? { fbUserEmail: email } : {}), params: { date: '2026-07-14' } });

const response = () => {
  const res = {
    status: jest.fn(() => res),
    send: jest.fn(() => res),
    json: jest.fn(() => res),
    set: jest.fn(() => res),
    setHeader: jest.fn(),
  };
  return res;
};
const answered = res => {
  const [call] = [...res.send.mock.calls, ...res.json.mock.calls];
  return call ? call[0] : undefined;
};

const FORBIDDEN = { error: 'forbidden', message: 'The operator check is not enabled for this login' };

function stored() {
  return createFakeDb({
    logins: {
      'admin-uid': { movementDetectionVisible: true },
      'noflag-uid': { admin: true },
      guest: { movementDetectionVisible: true },
      kiosk: { movementDetectionVisible: true },
    },
    movementDetections: { days: { '2026-07-14': { match: { seq: 1 } } } },
  });
}

describe('functions', () => {
  describe('movementDetections/http/actionGate', () => {
    let db;
    let dbGetter;

    beforeEach(() => {
      jest.clearAllMocks();
      db = stored();
      dbGetter = jest.fn(() => db);
    });

    const run = async (gate, req) => {
      const res = response();
      const next = jest.fn();
      await gate(req, res, next);
      return { res, next };
    };

    it('reads nothing and asks for no database when created', () => {
      const gate = requireOperatorCheckForActions({ db: dbGetter });
      expect(typeof gate).toBe('function');
      expect(gate.name).toBe('operatorCheckActionGate');
      expect(dbGetter).not.toHaveBeenCalled();
      expect(getDatabase).not.toHaveBeenCalled();
      expect(db.log.reads).toEqual([]);
    });

    it('uses the database of the Admin SDK by default, on the first request', async () => {
      getDatabase.mockReturnValue(db);
      const gate = requireOperatorCheckForActions();
      expect(getDatabase).not.toHaveBeenCalled();
      const { next } = await run(gate, request('admin-uid', 'admin@example.ch'));
      expect(next).toHaveBeenCalledWith();
      expect(getDatabase).toHaveBeenCalled();
    });

    it('lets an admin with the flag through after reading only the flag', async () => {
      const gate = requireOperatorCheckForActions({ db: dbGetter });
      const { res, next } = await run(gate, request('admin-uid', 'admin@example.ch'));
      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
      expect(res.status).not.toHaveBeenCalled();
      expect(db.log.reads).toEqual(['/logins/admin-uid/movementDetectionVisible']);
    });

    it('builds the flag reader once for several requests', async () => {
      const gate = requireOperatorCheckForActions({ db: dbGetter });
      await run(gate, request('admin-uid'));
      await run(gate, request('admin-uid'));
      expect(dbGetter).toHaveBeenCalledTimes(1);
    });

    it('refuses an admin without the flag in the legacy shape', async () => {
      const gate = requireOperatorCheckForActions({ db: dbGetter });
      const { res, next } = await run(gate, request('noflag-uid', 'noflag@example.ch'));
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(answered(res)).toEqual(FORBIDDEN);
      expect(db.log.reads).toEqual(['/logins/noflag-uid/movementDetectionVisible']);
      expect(logger.info).toHaveBeenCalledWith('Movement detection action refused', {
        uid: 'noflag-uid', reason: 'movement-detection-not-visible',
      });
      expect(JSON.stringify(logger.info.mock.calls)).not.toContain('noflag@example.ch');
    });

    it.each([['guest'], ['kiosk']])('refuses the shared session %s (listed as admin) without any read', async uid => {
      const gate = requireOperatorCheckForActions({ db: dbGetter });
      const { res, next } = await run(gate, request(uid));
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(answered(res)).toEqual(FORBIDDEN);
      expect(db.log.reads).toEqual([]);
      expect(logger.info).toHaveBeenCalledWith('Movement detection action refused', { uid, reason: 'shared-session' });
    });

    it('answers 500 without the message when the flag read fails', async () => {
      const failing = { ref: () => ({ once: async () => { throw new Error('database unavailable at /logins'); } }) };
      const gate = requireOperatorCheckForActions({ db: () => failing });
      const { res, next } = await run(gate, request('admin-uid', 'admin@example.ch'));
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(500);
      expect(answered(res)).toEqual({ error: 'internal_error' });
      expect(JSON.stringify(answered(res))).not.toContain('database unavailable');
      expect(logger.error).toHaveBeenCalledWith('Movement detection action gate failed', {
        uid: 'admin-uid', error: 'database unavailable at /logins',
      });
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain('admin@example.ch');
    });

    it('uses injected operator flags instead of the database', async () => {
      const operatorFlags = { loadVisibleFlag: jest.fn(async uid => uid === 'other-uid') };
      const gate = requireOperatorCheckForActions({ db: dbGetter, operatorFlags });
      const allowed = await run(gate, request('other-uid'));
      const refused = await run(gate, request('admin-uid'));
      expect(allowed.next).toHaveBeenCalledWith();
      expect(refused.res.status).toHaveBeenCalledWith(403);
      expect(operatorFlags.loadVisibleFlag.mock.calls).toEqual([['other-uid'], ['admin-uid']]);
      expect(dbGetter).not.toHaveBeenCalled();
      expect(db.log.reads).toEqual([]);
    });

    it('never reads below /movementDetections', async () => {
      const gate = requireOperatorCheckForActions({ db: dbGetter });
      for (const uid of ['admin-uid', 'noflag-uid', 'guest', 'kiosk']) {
        await run(gate, request(uid));
      }
      expect(db.log.reads.filter(path => path.startsWith('/movementDetections'))).toEqual([]);
      expect(db.log.queries).toEqual([]);
      expect(db.log.writes).toEqual([]);
    });
  });
});
