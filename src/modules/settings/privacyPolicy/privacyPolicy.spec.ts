import { call, put } from 'redux-saga/effects';
import { getIdToken } from '../../../util/firebase';
import { loadVisiblePolicy, publishPolicy } from '../settingsApi';
import { privacyPolicyUrlLoaded } from '../privacyPolicyUrl/actions';
import { reloadCustomsSyncStatus } from '../customsSyncStatus/actions';
import * as actions from './actions';
import reducer from './reducer';
import * as sagas from './sagas';

jest.mock('../../../util/firebase', () => ({ getIdToken: jest.fn() }));
jest.mock('../../../util/log', () => ({ error: jest.fn() }));

const details = {
  operator: 'AeroClub Muster', address: 'Flugplatz 1', email: 'datenschutz@example.ch',
  customs: false, additions: null, textVersion: 1,
};
const answer = {
  policy: { ...details, publishedAt: '2026-12-29T10:00:00.000Z' },
  url: 'https://lspl.flightbox.aero/#/privacy',
};
const initial = reducer(undefined, { type: '@@INIT' } as any);

describe('modules/settings/privacyPolicy', () => {
  it('loads the page without a token', () => {
    const saga = sagas.loadPrivacyPolicy();
    expect(saga.next().value).toEqual(call(loadVisiblePolicy));
    expect(saga.next(null as any).value).toEqual(put(actions.privacyPolicyLoaded(null)));
    expect(saga.next().done).toBe(true);
  });

  it('publishes and makes the page the link of the aerodrome', () => {
    const saga = sagas.publishPrivacyPolicy(actions.publishPrivacyPolicy(details));
    expect(saga.next().value).toEqual(call(getIdToken));
    expect(saga.next('token' as any).value).toEqual(call(publishPolicy, details, 'token'));
    expect(saga.next(answer as any).value).toEqual(put(privacyPolicyUrlLoaded(answer.url)));
    expect(saga.next().value).toEqual(put(actions.publishPrivacyPolicySuccess(answer)));
    expect(saga.next().value).toEqual(put(reloadCustomsSyncStatus()));
  });

  it('keeps the entries and reports it when publishing fails', () => {
    const loaded = reducer(initial, actions.privacyPolicyDetailsLoaded(answer));
    const failed = reducer(reducer(loaded, actions.publishPrivacyPolicy(details)), actions.publishPrivacyPolicyFailure());
    expect(failed).toMatchObject({ publishing: false, publishFailed: true, published: false });
    expect(failed.details.policy).toEqual(answer.policy);

    const saga = sagas.publishPrivacyPolicy(actions.publishPrivacyPolicy(details));
    saga.next();
    expect(saga.throw(new Error('offline')).value).toEqual(put(actions.publishPrivacyPolicyFailure()));
  });

  it('starts a visit without the result of an earlier one', () => {
    const published = reducer(initial, actions.publishPrivacyPolicySuccess(answer));
    expect(published).toMatchObject({ published: true });
    expect(reducer(published, actions.loadPrivacyPolicyDetails())).toMatchObject({
      published: false, details: { loaded: false },
    });
  });
});
