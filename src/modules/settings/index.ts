import {combineReducers} from 'redux';
import {all, fork} from 'redux-saga/effects'

import aerodromeStatus, {sagas as aerodromeStatusSagas} from './aerodromeStatus';
import aerodromeStatusBannerEnabled, {sagas as aerodromeStatusBannerEnabledSagas} from './aerodromeStatusBannerEnabled';
import aircrafts, {sagas as aircraftsSagas} from './aircrafts';
import lockDate, {sagas as lockDateSagas} from './lockDate';
import guestAccessToken, {sagas as guestAccessTokenSagas} from './guestAccessToken';
import kioskAccessToken, {sagas as kioskAccessTokenSagas} from './kioskAccessToken';
import invoiceRecipients, {sagas as invoiceRecipientsSagas} from './invoiceRecipients';
import privacyPolicyUrl, {sagas as privacyPolicyUrlSagas} from './privacyPolicyUrl';
import privacyPolicy, {sagas as privacyPolicySagas} from './privacyPolicy';
import movementRetentionDays, {sagas as movementRetentionDaysSagas} from './movementRetentionDays';
import messageRetentionDays, {sagas as messageRetentionDaysSagas} from './messageRetentionDays';
import customsSelfDeclaration, {sagas as customsSelfDeclarationSagas} from './customsSelfDeclaration';
import customsSyncStatus, {sagas as customsSyncStatusSagas} from './customsSyncStatus';
import helpText, {sagas as helpTextSagas} from './helpText';
import readAccess, {sagas as readAccessSagas} from './readAccess';

const reducer = combineReducers({
  aerodromeStatus,
  aerodromeStatusBannerEnabled,
  aircrafts,
  lockDate,
  guestAccessToken,
  kioskAccessToken,
  invoiceRecipients,
  privacyPolicyUrl,
  privacyPolicy,
  movementRetentionDays,
  messageRetentionDays,
  customsSelfDeclaration,
  customsSyncStatus,
  helpText,
  readAccess,
});

export function* sagas() {
  yield all([
    fork(aerodromeStatusSagas),
    fork(aerodromeStatusBannerEnabledSagas),
    fork(aircraftsSagas),
    fork(lockDateSagas),
    fork(guestAccessTokenSagas),
    fork(kioskAccessTokenSagas),
    fork(invoiceRecipientsSagas),
    fork(privacyPolicyUrlSagas),
    fork(privacyPolicySagas),
    fork(movementRetentionDaysSagas),
    fork(messageRetentionDaysSagas),
    fork(customsSelfDeclarationSagas),
    fork(customsSyncStatusSagas),
    fork(helpTextSagas),
    fork(readAccessSagas),
  ])
}

export default reducer;
