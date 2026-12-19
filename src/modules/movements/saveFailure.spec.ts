import {saveFailureOf} from './saveFailure';
import {MovementApiError} from './remoteApi';

// The failure of a save as the wizard shows it. The errors come from
// remoteApi.ts (MovementApiError) or as plain objects from redux state.
const failure = (props: Record<string, unknown>) => ({message: 'x', sent: true, ...props});

const both = (error: unknown) => [
  saveFailureOf(error, {isUpdate: false}),
  saveFailureOf(error, {isUpdate: true}),
];

describe('modules', () => {
  describe('movements/saveFailure', () => {
    it('reports a sign-in that failed before sending as sign-in', () => {
      ['no-id-token', 'id-token-failed'].forEach(reason => {
        const error = failure({status: 0, code: 'unauthenticated', reason, sent: false});
        expect(both(error)).toEqual([{kind: 'sign-in', fields: []}, {kind: 'sign-in', fields: []}]);
      });
    });

    it('reports an offline save, and a deadline that passed before sending, as not sent', () => {
      const offline = new MovementApiError('Offline: the movement was not sent',
        {status: 0, code: 'unavailable', reason: 'offline', sent: false});
      const timeout = failure({status: 0, code: 'unavailable', reason: 'timeout', sent: false});
      // A token refresh that failed for the network.
      const tokenNetwork = failure({status: 0, code: 'unavailable', reason: 'network-error', sent: false});

      [offline, timeout, tokenNetwork].forEach(error =>
        expect(both(error)).toEqual([{kind: 'not-sent', fields: []}, {kind: 'not-sent', fields: []}]));
    });

    it('reports a network error or timeout after sending as an unknown outcome for a new movement and as safe to retry for an edit', () => {
      const network = new MovementApiError('Network error', {status: 0, code: 'unavailable', reason: 'network-error'});
      const timeout = failure({status: 0, code: 'unavailable', reason: 'timeout', sent: true});
      // Plain objects from redux state may lack `sent`: they were sent.
      const withoutSent = {status: 0, code: 'unavailable', reason: 'network-error'};

      [network, timeout, withoutSent].forEach(error =>
        expect(both(error)).toEqual([{kind: 'unknown-outcome', fields: []}, {kind: 'retry', fields: []}]));
    });

    it('lists the refused fields of a validation error once each, in order', () => {
      const error = failure({
        status: 400,
        code: 'invalid-argument',
        reason: 'validation-failed',
        validationErrors: [
          {field: 'runway', reason: 'required'},
          {field: 'flightType', reason: 'not-for-aircraft-category'},
          {field: 'runway', reason: 'not-allowed'},
          {field: 'paymentMethod.method', reason: 'not-allowed'},
        ],
      });

      expect(both(error)).toEqual([
        {kind: 'invalid', fields: ['runway', 'flightType', 'paymentMethod.method']},
        {kind: 'invalid', fields: ['runway', 'flightType', 'paymentMethod.method']},
      ]);
    });

    it('reports a 400 without validation errors as failed', () => {
      [
        failure({status: 400, code: 'invalid-argument', reason: 'body-too-large', validationErrors: []}),
        failure({status: 400, code: 'invalid-argument', reason: 'invalid-body'}),
      ].forEach(error => expect(both(error)).toEqual([{kind: 'failed', fields: []}, {kind: 'failed', fields: []}]));
    });

    it('reports 401, 403 and 409 as sign-in, not allowed and locked', () => {
      expect(both(failure({status: 401, code: 'unauthenticated'})))
        .toEqual([{kind: 'sign-in', fields: []}, {kind: 'sign-in', fields: []}]);
      expect(both(failure({status: 403, code: 'permission-denied', reason: 'not-owner'})))
        .toEqual([{kind: 'not-allowed', fields: []}, {kind: 'not-allowed', fields: []}]);
      expect(both(failure({status: 409, code: 'failed-precondition', reason: 'movement-locked'})))
        .toEqual([{kind: 'locked', fields: []}, {kind: 'locked', fields: []}]);
    });

    it('reports a 404 of an edit as not found, and a 404 without the envelope as failed', () => {
      const notFound = failure({status: 404, code: 'not-found', reason: 'not-found'});
      // E.g. the HTML 404 of functions deployed without the routes.
      const withoutEnvelope = failure({status: 404, code: 'unknown', reason: null});

      expect(saveFailureOf(notFound, {isUpdate: true})).toEqual({kind: 'not-found', fields: []});
      expect(saveFailureOf(notFound, {isUpdate: false})).toEqual({kind: 'failed', fields: []});
      expect(both(withoutEnvelope)).toEqual([{kind: 'failed', fields: []}, {kind: 'failed', fields: []}]);
    });

    it('reports a server error as an unknown outcome for a new movement and as safe to retry for an edit', () => {
      [500, 502, 503].forEach(status =>
        expect(both(failure({status, code: status === 500 ? 'internal' : 'unknown'})))
          .toEqual([{kind: 'unknown-outcome', fields: []}, {kind: 'retry', fields: []}]));
    });

    // The database rules refused the write after the API accepted it: a
    // refused write changes nothing, so the movement was certainly not saved.
    it('reports a server error with reason rules-rejected as failed', () => {
      expect(both(failure({status: 500, code: 'internal', reason: 'rules-rejected'})))
        .toEqual([{kind: 'failed', fields: []}, {kind: 'failed', fields: []}]);
    });

    it('reports anything else as failed', () => {
      [
        null,
        undefined,
        'Save failed',
        {message: 'Save failed'},
        {status: '500'},
        new TypeError('x is undefined'),
        failure({status: 418, code: 'unknown'}),
        failure({status: 200, code: 'internal', reason: 'invalid-response'}),
      ].forEach(error => expect([error, both(error)]).toEqual([error, [{kind: 'failed', fields: []}, {kind: 'failed', fields: []}]]));
    });
  });
});
