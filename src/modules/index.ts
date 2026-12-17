import {combineReducers} from 'redux';
import {map} from 'ramda';
import {all, fork} from 'redux-saga/effects';

import aerodromes, {sagas as aerodromesSagas} from './aerodromes';
import aircrafts, {sagas as aircraftsSagas} from './aircrafts';
import apiKeys, {sagas as apiKeysSagas} from './apiKeys';
import auth, {sagas as authSagas} from './auth';
import customs, {sagas as customsSagas} from './customs';
import invoiceRecipients, {sagas as invoiceRecipientsSagas} from './invoiceRecipients';
import movements, {sagas as movementSagas} from './movements';
import settings, {sagas as settingsSagas} from './settings';
import messages, {sagas as messagesSagas} from './messages';
import reports, {sagas as reportsSagas} from './reports';
import ui, {sagas as uiSagas} from './ui';
import ppr, {sagas as pprSagas} from './ppr';
import profile, {sagas as profileSagas} from './profile';
import frequentAerodromes, {sagas as frequentAerodromesSagas} from './frequentAerodromes';
import movementDetections, {sagas as movementDetectionsSagas} from './movementDetections';

const createRootReducer = () => combineReducers({
  aerodromes,
  aircrafts,
  apiKeys,
  auth,
  customs,
  invoiceRecipients,
  movements,
  settings,
  messages,
  ppr,
  reports,
  ui,
  profile,
  frequentAerodromes,
  // Registered unconditionally (a static RootState); it stays at its default
  // state while movementDetectionEnabled is off, because its sagas do not run.
  movementDetections
});

export type RootState = ReturnType<ReturnType<typeof createRootReducer>>;
export type AppDispatch = import('redux').Dispatch;

const forkSagas = map(fork);

// Evaluated when the root saga starts, never at module load.
const movementDetectionEnabled = () =>
  typeof __CONF__ !== 'undefined' && __CONF__ !== null && __CONF__.movementDetectionEnabled === true;

export const sagas = function* rootSaga() {
  const featureSagas = movementDetectionEnabled() ? [movementDetectionsSagas] : [];
  yield all(forkSagas([
    aerodromesSagas,
    aircraftsSagas,
    apiKeysSagas,
    authSagas,
    invoiceRecipientsSagas,
    movementSagas,
    settingsSagas,
    messagesSagas,
    pprSagas,
    reportsSagas,
    uiSagas,
    profileSagas,
    frequentAerodromesSagas,
    customsSagas,
    ...featureSagas
  ]))
};

export default createRootReducer;
