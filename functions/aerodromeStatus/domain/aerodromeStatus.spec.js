/** @jest-environment node */
'use strict';

const {
  STATUSES,
  MAX_DETAILS_LENGTH,
  statusChangeOf,
  statusRecord,
  statusHistoryFromStore,
} = require('./aerodromeStatus');

describe('functions', () => {
  describe('aerodromeStatus/domain/aerodromeStatus', () => {
    describe('statusChangeOf', () => {
      it.each(STATUSES.map(status => [status]))('takes the status %p', status => {
        expect(statusChangeOf({ status, details: 'Piste nass' })).toEqual({ change: { status, details: 'Piste nass' } });
      });

      it('trims the text and keeps its line breaks as \\n', () => {
        expect(statusChangeOf({ status: 'restricted', details: '  Piste 06\r\nnur bis 12 Uhr\r ' }))
          .toEqual({ change: { status: 'restricted', details: 'Piste 06\nnur bis 12 Uhr' } });
      });

      it.each([[undefined], [null], [''], ['  ']])('takes the text %p as none', details => {
        expect(statusChangeOf({ status: 'open', details })).toEqual({ change: { status: 'open', details: '' } });
      });

      it('ignores other fields', () => {
        expect(statusChangeOf({ status: 'open', details: '', uid: 'other', timestamp: 1 }))
          .toEqual({ change: { status: 'open', details: '' } });
      });

      it.each([[undefined], ['OPEN'], ['unknown'], [1], [null]])('refuses the status %p', status => {
        expect(statusChangeOf({ status, details: '' })).toEqual({
          validationErrors: [{ field: 'status', reason: 'invalid' }],
        });
      });

      it('refuses a text that is none or too long', () => {
        expect(statusChangeOf({ status: 'closed', details: 5 })).toEqual({
          validationErrors: [{ field: 'details', reason: 'not-a-string' }],
        });
        expect(statusChangeOf({ status: 'closed', details: 'x'.repeat(MAX_DETAILS_LENGTH) }).change.details)
          .toHaveLength(MAX_DETAILS_LENGTH);
        expect(statusChangeOf({ status: 'shut', details: 'x'.repeat(MAX_DETAILS_LENGTH + 1) })).toEqual({
          validationErrors: [{ field: 'status', reason: 'invalid' }, { field: 'details', reason: 'too-long' }],
        });
      });
    });

    describe('statusRecord', () => {
      const change = { status: 'closed', details: 'Schnee' };

      it('names the admin by uid, e-mail and the name of the profile', () => {
        expect(statusRecord({
          change,
          actor: { uid: 'admin-uid', email: 'admin@example.com' },
          author: { firstname: ' Erika ', lastname: 'Muster' },
          now: 1765000000000,
        })).toEqual({
          status: 'closed',
          details: 'Schnee',
          timestamp: 1765000000000,
          by: 'admin-uid',
          uid: 'admin-uid',
          firstname: 'Erika',
          lastname: 'Muster',
          email: 'admin@example.com',
        });
      });

      it('stores null for what is unknown', () => {
        expect(statusRecord({ change, actor: { uid: 'admin-uid', email: null }, author: null, now: 1 })).toEqual({
          status: 'closed',
          details: 'Schnee',
          timestamp: 1,
          by: 'admin-uid',
          uid: 'admin-uid',
          firstname: null,
          lastname: null,
          email: null,
        });
        expect(statusRecord({
          change,
          actor: { uid: 'admin-uid', email: '' },
          author: { firstname: ' ', lastname: 7 },
          now: 1,
        })).toMatchObject({ firstname: null, lastname: null, email: null });
      });
    });

    describe('statusHistoryFromStore', () => {
      it('lists the changes newest first, with their fields', () => {
        expect(statusHistoryFromStore({
          '-A1': { status: 'open', details: '', timestamp: 1, by: 'uid-1', uid: 'uid-1' },
          '-B2': {
            status: 'closed',
            details: 'Schnee',
            timestamp: 3,
            by: 'uid-2',
            uid: 'uid-2',
            firstname: 'Erika',
            lastname: 'Muster',
            email: 'erika@example.com',
          },
          '-C3': { status: 'restricted', details: 'Piste nass', timestamp: 2, by: 'admin@example.com' },
        })).toEqual([
          {
            key: '-B2',
            status: 'closed',
            details: 'Schnee',
            timestamp: 3,
            by: 'uid-2',
            uid: 'uid-2',
            firstname: 'Erika',
            lastname: 'Muster',
            email: 'erika@example.com',
          },
          { key: '-C3', status: 'restricted', details: 'Piste nass', timestamp: 2, by: 'admin@example.com' },
          { key: '-A1', status: 'open', details: '', timestamp: 1, by: 'uid-1', uid: 'uid-1' },
        ]);
      });

      it('orders changes of the same time by key, newest first', () => {
        expect(statusHistoryFromStore({
          '-A1': { status: 'open', timestamp: 5 },
          '-B2': { status: 'closed', timestamp: 5 },
        }).map(entry => entry.key)).toEqual(['-B2', '-A1']);
      });

      it('skips entries without a time and leaves out fields of another type', () => {
        expect(statusHistoryFromStore({
          '-A1': { status: 'open', details: 1, timestamp: 1, firstname: null },
          '-B2': { status: 'closed', timestamp: 'gestern' },
          '-C3': 'kaputt',
          '-D4': null,
        })).toEqual([{ key: '-A1', status: 'open', timestamp: 1 }]);
      });

      it.each([[null], [undefined], ['x'], [[{ status: 'open', timestamp: 1 }]]])('answers no changes for %p', stored => {
        expect(statusHistoryFromStore(stored)).toEqual([]);
      });
    });
  });
});
