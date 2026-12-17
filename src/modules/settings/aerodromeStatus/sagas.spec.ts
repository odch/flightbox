import {call, put, select, delay} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import ImmutableItemsArray from "../../../util/ImmutableItemsArray"
import {getIdToken} from '../../../util/firebase';

jest.mock('../../../util/firebase');

describe('modules', () => {
  describe('settings', () => {
    describe('aerodromeStatus', () => {
      describe('sagas', () => {
        describe('loadAerodromeStatus', () => {
          it('should load the last changes through the API, the newest as the current status', () => {
            const generator: any = sagas.loadAerodromeStatus();

            expect(generator.next().value).toEqual(put(actions.aerodromeStatusLoading()));
            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value).toEqual(call(remote.loadHistory, 'id-token'));

            const history = [{
              key: 'status2',
              status: 'restricted',
              details: 'Eine Landung pro Pilot pro Tag.',
              timestamp: 1584443700000,
              by: '10424'
            }, {
              key: 'status1',
              status: 'open',
              details: '',
              timestamp: 1584266400000,
              by: '23524'
            }];

            expect(generator.next(history).value).toEqual(put(actions.aerodromeStatusLoaded({
              status: 'restricted',
              details: 'Eine Landung pro Pilot pro Tag.'
            }, new ImmutableItemsArray(history))));

            expect(generator.next().done).toEqual(true);
          });

          it('should take a change without a text as one with an empty text', () => {
            const generator: any = sagas.loadAerodromeStatus();
            generator.next();
            generator.next();
            generator.next('id-token');

            const history = [{key: 'status1', status: 'closed', timestamp: 1}];
            expect(generator.next(history).value).toEqual(put(actions.aerodromeStatusLoaded({
              status: 'closed',
              details: ''
            }, new ImmutableItemsArray(history))));
          });

          it('should handle an empty history', () => {
            const generator: any = sagas.loadAerodromeStatus();

            expect(generator.next().value).toEqual(put(actions.aerodromeStatusLoading()));
            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value).toEqual(call(remote.loadHistory, 'id-token'));

            expect(generator.next([]).value).toEqual(
              put(actions.aerodromeStatusLoaded({
                status: null,
                details: ''
              }, new ImmutableItemsArray([])))
            );

            expect(generator.next().done).toEqual(true);
          });

          it('should handle an error silently', () => {
            const generator: any = sagas.loadAerodromeStatus();

            expect(generator.next().value).toEqual(put(actions.aerodromeStatusLoading()));
            expect(generator.next().value).toEqual(call(getIdToken));

            const result = generator.throw(new Error('load failed'));
            expect(result.done).toEqual(true);
          });
        });

        describe('saveAerodromeStatus', () => {
          it('should send the status and its text, the server adds who and when', () => {
            const action = actions.saveAerodromeStatus({
              status: 'restricted',
              details: 'Eine Landung pro Person pro Tag.',
              by: 'spoofed',
            } as any)

            const generator: any = sagas.saveAerodromeStatus(action);

            expect(generator.next().value).toEqual(put(actions.setAerodromeStatusSaving()));
            expect(generator.next().value).toEqual(select(sagas.authSelector));
            expect(generator.next({admin: true, uid: '30004'}).value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value).toEqual(call(remote.save, {
              status: 'restricted',
              details: 'Eine Landung pro Person pro Tag.'
            }, 'id-token'));
            expect(generator.next().value).toEqual(put(actions.saveAerodromeStatusSuccess()));
            expect(generator.next().value).toEqual(call(sagas.loadAerodromeStatus));
            expect(generator.next().done).toEqual(true);
          });

          it('should send nothing when the user is no admin', () => {
            for (const auth of [null, {admin: false, uid: 'pilot'}]) {
              const generator: any = sagas.saveAerodromeStatus(actions.saveAerodromeStatus({status: 'open', details: ''}));

              expect(generator.next().value).toEqual(put(actions.setAerodromeStatusSaving()));
              expect(generator.next().value).toEqual(select(sagas.authSelector));
              expect(generator.next(auth).done).toEqual(true);
            }
          });

          it('should handle a failed request silently', () => {
            const generator: any = sagas.saveAerodromeStatus(actions.saveAerodromeStatus({status: 'open', details: ''}));
            generator.next();
            generator.next();
            generator.next({admin: true, uid: '30004'});
            generator.next('id-token');

            expect(generator.throw(new Error('403')).done).toEqual(true);
          });
        });

        describe('mapCurrentStatus', () => {
          it('maps the API response to the widget shape', () => {
            expect(sagas.mapCurrentStatus({
              status: 'restricted',
              message: 'Eine Landung pro Pilot pro Tag.',
              last_update_date: '2020-03-17T11:15:00.000Z',
            })).toEqual({
              status: 'restricted',
              details: 'Eine Landung pro Pilot pro Tag.',
              timestamp: new Date('2020-03-17T11:15:00.000Z').getTime(),
            });
          });

          it('returns null when there is no current status', () => {
            expect(sagas.mapCurrentStatus({})).toBeNull();
            expect(sagas.mapCurrentStatus(null)).toBeNull();
          });
        });

        describe('pollCurrentAerodromeStatus', () => {
          it('fetches the status API, dispatches the mapped status, then delays', () => {
            const generator = sagas.pollCurrentAerodromeStatus();

            expect(generator.next().value).toEqual(call(remote.fetchCurrentStatus));

            const response = {
              status: 'restricted',
              message: 'Eine Landung pro Pilot pro Tag.',
              last_update_date: '2020-03-17T11:15:00.000Z',
            };

            expect(generator.next(response).value).toEqual(
              put(actions.setCurrentAerodromeStatus({
                status: 'restricted',
                details: 'Eine Landung pro Pilot pro Tag.',
                timestamp: new Date('2020-03-17T11:15:00.000Z').getTime(),
              }))
            );

            expect(generator.next().value).toEqual(delay(sagas.POLL_INTERVAL_MS));
          });

          it('dispatches null when the API returns no current status', () => {
            const generator = sagas.pollCurrentAerodromeStatus();

            expect(generator.next().value).toEqual(call(remote.fetchCurrentStatus));
            expect(generator.next({}).value).toEqual(
              put(actions.setCurrentAerodromeStatus(null))
            );
            expect(generator.next().value).toEqual(delay(sagas.POLL_INTERVAL_MS));
          });

          it('keeps polling after a fetch error', () => {
            const generator = sagas.pollCurrentAerodromeStatus();

            expect(generator.next().value).toEqual(call(remote.fetchCurrentStatus));
            // The thrown fetch error is caught; the saga still delays and loops.
            expect(generator.throw(new Error('network')).value)
              .toEqual(delay(sagas.POLL_INTERVAL_MS));
          });
        });
      });
    });
  });
});
