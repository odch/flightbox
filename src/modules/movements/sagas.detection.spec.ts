import {call, put, select, takeLatest} from 'redux-saga/effects';
import {runSaga} from 'redux-saga';
import * as actions from './actions';
import * as sagas from './sagas';
import {getIdToken} from '../../util/firebase';
import * as detectionsRemote from '../movementDetections/remote';
import {loadRemote} from '../profile';
import {error as logError} from '../../util/log';
import {setPendingRecord} from '../movementDetections/actions';
import {CANCEL_WIZARD} from '../ui/movements/actions';
import {AppApiError} from '../../util/appApi';
import {history} from '../../history';

jest.mock('./remote');
jest.mock('../profile/remote');
jest.mock('../../util/firebase', () => ({getIdToken: jest.fn(), currentUid: jest.fn()}));
jest.mock('../movementDetections/remote', () => ({loadRow: jest.fn()}));
jest.mock('../../util/log', () => ({error: jest.fn()}));
jest.mock('firebase/database', () => ({
  onChildAdded: jest.fn(() => jest.fn()),
  onChildChanged: jest.fn(() => jest.fn()),
  onChildRemoved: jest.fn(() => jest.fn()),
}));

const DATE = '2026-07-14';
const ROW_ID = 'd_adsb_icao_4b1a2c_T_29712345';

const departureRow = {
  kind: 'missing',
  status: 'open',
  detectionIds: {'adsb_icao_4b1a2c_T_29712345': true, 'ogn_icao_4b1a2c_T_29712345': true},
  prefill: {
    movementType: 'departure',
    date: DATE,
    time: '09:00',
    immatriculation: 'HBXYZ',
    aircraftType: 'C172',
    runway: '30',
    departureRoute: 'W',
  },
};

const arrivalRow = {
  kind: 'missing',
  status: 'open',
  detectionIds: {'adsb_icao_4b0001_L_29712400': true},
  prefill: {movementType: 'arrival', date: DATE, time: '09:55', runway: '12', arrivalRoute: 'N', landingCount: 1},
};

// The admin's own profile defaults, which must not be carried over.
const profileDefaults = {
  memberNr: '42',
  firstname: 'Ada',
  lastname: 'Admin',
  email: 'admin@example.ch',
  phone: '+41000000000',
  immatriculation: 'HBADM',
  aircraftType: 'DR40',
  mtow: 1000,
  aircraftCategory: 'Flugzeug',
};

const stateWithRow = (row: any, date = DATE) => ({
  date,
  day: {loading: false, data: {match: {rows: {[ROW_ID]: row}}}},
});

describe('modules', () => {
  describe('movements', () => {
    describe('sagas (movement detection)', () => {
      describe('getDefaultValuesFromDetection', () => {
        it('takes the row from the state, removes the profile fields and copies the prefill', () => {
          const generator = sagas.getDefaultValuesFromDetection('departure', DATE, ROW_ID);

          expect(generator.next().value).toEqual(select(sagas.movementDetectionsSelector));
          expect(generator.next(stateWithRow(departureRow)).value).toEqual(call(sagas.departureBaseValues));

          const base = {...profileDefaults, type: 'departure', date: '2026-07-20', time: '12:15', location: 'LSZT'};
          expect(generator.next(base).value).toEqual(put(setPendingRecord({
            date: DATE,
            rowId: ROW_ID,
            movementType: 'departure',
            detectionIds: ['adsb_icao_4b1a2c_T_29712345', 'ogn_icao_4b1a2c_T_29712345'],
          })));

          const result = generator.next();
          expect(result.done).toBe(true);
          expect(result.value).toEqual({
            type: 'departure',
            location: 'LSZT',
            date: DATE,
            time: '09:00',
            immatriculation: 'HBXYZ',
            aircraftType: 'C172',
            runway: '30',
            departureRoute: 'W',
          });
          expect(result.value).not.toHaveProperty('movementType');
          expect(result.value).not.toHaveProperty('email');
          expect(result.value).not.toHaveProperty('phone');
        });

        it('reads the row from the API when another day is on screen', () => {
          const generator = sagas.getDefaultValuesFromDetection('arrival', DATE, ROW_ID);

          generator.next();
          expect(generator.next(stateWithRow(departureRow, '2026-07-13')).value)
            .toEqual(call(detectionsRemote.loadRow, DATE, ROW_ID));
          // The API answers the detection ids and the prefill of the row only
          const answer = {detectionIds: arrivalRow.detectionIds, prefill: arrivalRow.prefill};
          expect(generator.next(answer).value).toEqual(call(sagas.arrivalBaseValues));

          const base = {...profileDefaults, type: 'arrival', date: '2026-07-20', time: '12:00'};
          expect(generator.next(base).value).toEqual(put(setPendingRecord({
            date: DATE,
            rowId: ROW_ID,
            movementType: 'arrival',
            detectionIds: ['adsb_icao_4b0001_L_29712400'],
          })));
          expect(generator.next().value).toEqual({
            type: 'arrival',
            date: DATE,
            time: '09:55',
            runway: '12',
            arrivalRoute: 'N',
            landingCount: 1,
          });
        });

        // The admin's profile is dropped from these values anyway: no
        // request for it
        it.each([
          ['departure', departureRow, {runway: '30', departureRoute: 'W', immatriculation: 'HBXYZ', aircraftType: 'C172'}],
          ['arrival', arrivalRow, {runway: '12', arrivalRoute: 'N', landingCount: 1}],
        ])('neither takes a token nor loads the profile for a %s', async (movementType, row, prefilled) => {
          jest.clearAllMocks();
          (getIdToken as jest.Mock).mockResolvedValue('id-token');
          (loadRemote as jest.Mock).mockResolvedValue({...profileDefaults});
          const state = {
            auth: {data: {uid: 'admin-uid', admin: true, guest: false, kiosk: false, email: 'admin@example.ch'}},
            movementDetections: stateWithRow(row),
          };
          const dispatched: any[] = [];

          const values = await runSaga(
            {getState: () => state, dispatch: (action: any) => dispatched.push(action)},
            sagas.getDefaultValuesFromDetection, movementType, DATE, ROW_ID,
          ).toPromise();

          expect(getIdToken).not.toHaveBeenCalled();
          expect(loadRemote).not.toHaveBeenCalled();
          expect(logError).not.toHaveBeenCalled();
          expect(values).toEqual({
            type: movementType,
            date: DATE,
            time: (row.prefill as any).time,
            ...prefilled,
          });
          expect(dispatched).toEqual([setPendingRecord({
            date: DATE,
            rowId: ROW_ID,
            movementType: movementType as 'departure' | 'arrival',
            detectionIds: Object.keys(row.detectionIds),
          })]);
        });

        it('reads the row from the API when the slice has no data', () => {
          const generator = sagas.getDefaultValuesFromDetection('arrival', DATE, ROW_ID);
          generator.next();
          expect(generator.next({date: DATE, day: {loading: true, data: null}}).value)
            .toEqual(call(detectionsRemote.loadRow, DATE, ROW_ID));
        });

        it('throws when the API has no such row (or the URL is not one)', () => {
          const generator = sagas.getDefaultValuesFromDetection('departure', DATE, ROW_ID);
          generator.next();
          expect(generator.next(undefined).value).toEqual(call(detectionsRemote.loadRow, DATE, ROW_ID));
          expect(() => generator.next(null)).toThrow('No prefill for this movement detection row');
        });

        it('throws for a row of the API without prefill or with one of another type', () => {
          const noPrefill = sagas.getDefaultValuesFromDetection('departure', DATE, ROW_ID);
          noPrefill.next();
          noPrefill.next(undefined);
          expect(() => noPrefill.next({detectionIds: departureRow.detectionIds})).toThrow();

          const otherType = sagas.getDefaultValuesFromDetection('arrival', DATE, ROW_ID);
          otherType.next();
          otherType.next(undefined);
          expect(() => otherType.next({detectionIds: departureRow.detectionIds, prefill: departureRow.prefill}))
            .toThrow();
        });

        it('throws when the row has no prefill or one of another type', () => {
          const noPrefill = sagas.getDefaultValuesFromDetection('departure', DATE, ROW_ID);
          noPrefill.next();
          expect(() => noPrefill.next(stateWithRow({...departureRow, prefill: undefined}))).toThrow();

          const otherType = sagas.getDefaultValuesFromDetection('arrival', DATE, ROW_ID);
          otherType.next();
          expect(() => otherType.next(stateWithRow(departureRow))).toThrow();
        });
      });

      // The row of the URL comes from the API; when it cannot be had (no
      // such row, a refusal, a failed request) the wizard does not open
      // and the user lands on the start page, as before with the database.
      describe('a row the API does not give', () => {
        let push: jest.SpyInstance;

        beforeEach(() => {
          jest.clearAllMocks();
          push = jest.spyOn(history, 'push').mockImplementation(() => undefined);
        });

        afterEach(() => {
          push.mockRestore();
        });

        it.each([
          ['no such row', () => Promise.resolve(null)],
          ['a refusal', () => Promise.reject(new AppApiError('Failed', 403, 'movement-detection-not-visible'))],
          ['a missing route', () => Promise.reject(new AppApiError('Failed', 404, null))],
          ['a server error', () => Promise.reject(new AppApiError('Failed', 500, null))],
          ['a network error', () => Promise.reject(new TypeError('Failed to fetch'))],
        ])('sends the user home on %s', async (label, answer) => {
          (detectionsRemote.loadRow as jest.Mock).mockImplementation(answer);
          const state = {
            auth: {data: {uid: 'admin-uid', admin: true, guest: false, kiosk: false}},
            movementDetections: {date: '2026-07-13', day: {loading: false, data: null}},
          };
          const dispatched: any[] = [];

          await runSaga(
            {getState: () => state, dispatch: (action: any) => dispatched.push(action)},
            sagas.initNewMovementFromDetection, actions.initNewMovementFromDetection('departure', DATE, ROW_ID),
          ).toPromise();

          expect(detectionsRemote.loadRow).toHaveBeenCalledTimes(1);
          expect(detectionsRemote.loadRow).toHaveBeenCalledWith(DATE, ROW_ID);
          expect(dispatched).toEqual([actions.startInitializeWizard()]);
          expect(push).toHaveBeenCalledWith('/');
          expect(logError).toHaveBeenCalledWith('Failed to initialize movement wizard', expect.any(Error));
        });

        // The error report goes to Sentry: it names the HTTP status, never
        // the path of the request, whose row id carries an aircraft address
        // or a tow plane's registration.
        it.each([
          ['a refusal', 403, 'movement-detection-not-visible', 'd_adsb_icao_4b1a2c_T_29712345'],
          ['a missing route', 404, null, 'd_adsb_icao_4b1a2c_T_29712345'],
          ['a server error', 500, null, 't_HBTOW1'],
        ])('reports %s without the row id', async (label, status, reason, rowId) => {
          const message = `Failed to GET app/movement-detections/days/${DATE}/rows/${rowId}: ${status}`;
          (detectionsRemote.loadRow as jest.Mock).mockRejectedValue(new AppApiError(message, status, reason));
          const state = {
            auth: {data: {uid: 'admin-uid', admin: true, guest: false, kiosk: false}},
            movementDetections: {date: '2026-07-13', day: {loading: false, data: null}},
          };

          await runSaga(
            {getState: () => state, dispatch: () => undefined},
            sagas.initNewMovementFromDetection, actions.initNewMovementFromDetection('departure', DATE, rowId),
          ).toPromise();

          expect(push).toHaveBeenCalledWith('/');
          expect(logError).toHaveBeenCalledTimes(1);
          const reported = (logError as jest.Mock).mock.calls[0][1];
          expect(reported).toBeInstanceOf(Error);
          expect(reported).not.toBeInstanceOf(AppApiError);
          expect(reported.message).toBe(`Movement detection row load failed (HTTP ${status})`);
          const text = `${reported.message} ${reported.stack} ${JSON.stringify(reported)}`;
          [rowId, 'HBTOW1', '4b1a2c', 'rows/'].forEach(value => expect(text).not.toContain(value));
        });
      });

      describe('initNewMovementFromDetection', () => {
        it('initializes the wizard with the detection loader', () => {
          const action = actions.initNewMovementFromDetection('arrival', DATE, ROW_ID);
          expect(action).toEqual({
            type: actions.INIT_NEW_MOVEMENT_FROM_DETECTION,
            payload: {movementType: 'arrival', date: DATE, rowId: ROW_ID},
          });

          const generator = sagas.initNewMovementFromDetection(action);
          expect(generator.next().value)
            .toEqual(call(sagas.initMovement, sagas.getDefaultValuesFromDetection, 'arrival', DATE, ROW_ID));
          expect(generator.next().done).toBe(true);
        });
      });

      // The detection prefill starts the wizard like the other inits, under
      // their one takeLatest (a later start cancels a pending load), and only
      // where movement detection is on.
      describe('root saga', () => {
        const watcher = takeLatest([
          actions.EDIT_MOVEMENT,
          actions.INIT_NEW_MOVEMENT,
          actions.INIT_NEW_MOVEMENT_FROM_MOVEMENT,
          actions.INIT_NEW_MOVEMENT_FROM_DETECTION,
          CANCEL_WIZARD,
          actions.LEAVE_WIZARD,
        ], sagas.initWizard);
        const watchers = () => (sagas.default().next().value as any).payload;
        // Every action type any watcher of the root saga takes, whether
        // watched alone or in a list of patterns.
        const watchedTypes = () => watchers()
          .filter((effect: any) => effect.type === 'FORK' && effect.payload.args)
          .reduce((types: unknown[], effect: any) => types.concat(effect.payload.args[0]), []);

        afterEach(() => {
          delete (global as any).__CONF__;
        });

        it('does not watch INIT_NEW_MOVEMENT_FROM_DETECTION when the flag is off', () => {
          expect(watchedTypes()).toContain(actions.INIT_NEW_MOVEMENT);
          expect(watchedTypes()).not.toContain(actions.INIT_NEW_MOVEMENT_FROM_DETECTION);
          (global as any).__CONF__ = {movementDetectionEnabled: 'true'};
          expect(watchedTypes()).not.toContain(actions.INIT_NEW_MOVEMENT_FROM_DETECTION);
          (global as any).__CONF__ = {};
          expect(watchedTypes()).not.toContain(actions.INIT_NEW_MOVEMENT_FROM_DETECTION);
        });

        it('watches INIT_NEW_MOVEMENT_FROM_DETECTION when the flag is on', () => {
          (global as any).__CONF__ = {movementDetectionEnabled: true};
          expect(watchers()).toContainEqual(watcher);
        });

        it('starts the detection init for INIT_NEW_MOVEMENT_FROM_DETECTION', () => {
          const action = actions.initNewMovementFromDetection('departure', DATE, ROW_ID);
          const generator = sagas.initWizard(action);

          expect(generator.next().value).toEqual(call(sagas.initNewMovementFromDetection, action));
          expect(generator.next().done).toBe(true);
        });
      });
    });
  });
});
