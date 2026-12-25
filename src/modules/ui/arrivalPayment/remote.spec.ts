jest.mock('../../../util/firebase');
// The app API client: requests mocked, the real error class.
jest.mock('../../../util/appApi', () => ({
  ...jest.requireActual('../../../util/appApi'),
  appApiRequest: jest.fn(),
}));

import {getIdToken} from '../../../util/firebase';
import {appApiRequest, AppApiError} from '../../../util/appApi';
import {
  loadPayment, choosePayment, loadPaymentStatus, cancelPayment, isPaymentUnavailable,
  isSafeCheckoutUrl, isRequestTimeout, MOVEMENT_KEY, PAYMENT_ID
} from './remote';

const KEY = '-Nk';
const ID = '-Nabc123_XYZ-def4568';
const PAYMENT_PATH = 'app/movements/arrivals/-Nk/payment';
const STRIPE_URL = 'https://checkout.stripe.com/c/pay/cs_test_1#fid';

const request = appApiRequest as jest.Mock;

const abortError = () => {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
};

describe('modules', () => {
  describe('ui/arrivalPayment/remote', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      (getIdToken as jest.Mock).mockResolvedValue('id-token');
    });

    it('names the movement key and the payment id like the server', () => {
      expect(MOVEMENT_KEY.test('-Nk')).toBe(true);
      expect(MOVEMENT_KEY.test('a'.repeat(128))).toBe(true);
      expect(MOVEMENT_KEY.test('a'.repeat(129))).toBe(false);
      expect(MOVEMENT_KEY.test('')).toBe(false);
      expect(MOVEMENT_KEY.test('a/b')).toBe(false);
      expect(PAYMENT_ID.test(ID)).toBe(true);
      expect(PAYMENT_ID.test(ID.slice(1))).toBe(false);
      expect(PAYMENT_ID.test(`${ID}a`)).toBe(false);
    });

    describe('loadPayment', () => {
      const ANSWER = {
        due: true,
        amount: 30,
        currency: 'CHF',
        options: [{method: 'cash'}, {method: 'invoice', invoiceRecipientName: 'Club'}],
        state: 'open',
      };

      it('reads the payment of the arrival with the ID token and a timeout of 30 s', async () => {
        request.mockResolvedValue(ANSWER);

        await expect(loadPayment(KEY)).resolves.toEqual(ANSWER);

        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith('GET', PAYMENT_PATH, 'id-token', undefined, {timeoutMs: 30000});
      });

      it('keeps the payment methods an online payment is limited to, and of no other method', async () => {
        request.mockResolvedValue({
          ...ANSWER,
          options: [
            {method: 'checkout', paymentMethodTypes: ['twint', 7]},
            {method: 'checkout', paymentMethodTypes: 'twint'},
            {method: 'cash', paymentMethodTypes: ['twint']},
          ],
        });
        expect((await loadPayment(KEY)).options)
          .toEqual([{method: 'checkout', paymentMethodTypes: ['twint']}, {method: 'checkout'}, {method: 'cash'}]);
      });

      it.each([
        ['a slash', 'a/b'],
        ['a dot', 'a.b'],
        ['an empty key', ''],
        ['129 characters', 'a'.repeat(129)],
        ['a percent sign', 'a%2Fb'],
      ])('refuses a key with %s before any request', async (label, key) => {
        await expect(loadPayment(key)).rejects.toThrow('Invalid movement key');
        expect(request).not.toHaveBeenCalled();
        expect(getIdToken).not.toHaveBeenCalled();
      });

      it('fails when nobody is signed in', async () => {
        (getIdToken as jest.Mock).mockRejectedValue(new Error('Not signed in'));
        await expect(loadPayment(KEY)).rejects.toThrow('Not signed in');
        expect(request).not.toHaveBeenCalled();
      });

      it('passes a refusal of the API on', async () => {
        const refusal = new AppApiError('Failed', 404, 'not-found');
        request.mockRejectedValue(refusal);
        await expect(loadPayment(KEY)).rejects.toBe(refusal);
      });

      it('passes an expired timeout on as the AbortError of the fetch', async () => {
        const error = abortError();
        request.mockRejectedValue(error);
        await expect(loadPayment(KEY)).rejects.toBe(error);
      });

      it('answers CHF when the currency is missing', async () => {
        request.mockResolvedValue({due: true, amount: 30, options: [{method: 'cash'}], state: 'open'});
        await expect(loadPayment(KEY)).resolves.toEqual({
          due: true, amount: 30, currency: 'CHF', options: [{method: 'cash'}], state: 'open',
        });
      });

      it('keeps an amount of null', async () => {
        request.mockResolvedValue({due: false, amount: null, currency: 'CHF', options: [], state: 'open'});
        await expect(loadPayment(KEY)).resolves.toEqual({
          due: false, amount: null, currency: 'CHF', options: [], state: 'open',
        });
      });

      it.each(['open', 'pending', 'paid', 'arranged'])('keeps the state %s', async state => {
        request.mockResolvedValue({...ANSWER, state});
        expect((await loadPayment(KEY)).state).toBe(state);
      });

      it.each([['unknown'], [''], [null], [undefined], [42]])('answers an unknown state %p as open', async state => {
        request.mockResolvedValue({...ANSWER, state});
        expect((await loadPayment(KEY)).state).toBe('open');
      });

      it('drops an invoice option without a recipient name and options without a method', async () => {
        request.mockResolvedValue({
          ...ANSWER,
          options: [
            {method: 'cash'},
            {method: 'invoice'},
            {method: 'invoice', invoiceRecipientName: 42},
            {method: 'invoice', invoiceRecipientName: 'Club'},
            {method: 7},
            {},
            null,
            'card',
          ],
        });
        expect((await loadPayment(KEY)).options).toEqual([
          {method: 'cash'},
          {method: 'invoice', invoiceRecipientName: 'Club'},
        ]);
      });

      it.each([
        ['no object', null],
        ['an array', [ANSWER]],
        ['due missing', {...ANSWER, due: undefined}],
        ['due as a string', {...ANSWER, due: 'true'}],
        ['an amount as a string', {...ANSWER, amount: '30'}],
        ['an infinite amount', {...ANSWER, amount: Infinity}],
        ['an amount that is not a number', {...ANSWER, amount: NaN}],
        ['a currency that is no string', {...ANSWER, currency: 5}],
        ['options that are no array', {...ANSWER, options: {method: 'cash'}}],
        ['options missing', {...ANSWER, options: undefined}],
      ])('refuses an answer with %s', async (label, answer) => {
        request.mockResolvedValue(answer);
        await expect(loadPayment(KEY)).rejects.toThrow('Malformed payment answer');
      });
    });

    describe('choosePayment', () => {
      it('posts the method alone, with the ID token and a timeout of 90 s', async () => {
        request.mockResolvedValue({method: 'cash'});

        await expect(choosePayment(KEY, {method: 'cash'})).resolves.toEqual({method: 'cash'});

        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith('POST', PAYMENT_PATH, 'id-token', {method: 'cash'}, {timeoutMs: 90000});
      });

      it('posts the recipient of an invoice with the method', async () => {
        request.mockResolvedValue({method: 'invoice', invoiceRecipientName: 'Club'});

        await expect(choosePayment(KEY, {method: 'invoice', invoiceRecipientName: 'Club'}))
          .resolves.toEqual({method: 'invoice', invoiceRecipientName: 'Club'});

        expect(request).toHaveBeenCalledWith('POST', PAYMENT_PATH, 'id-token',
          {method: 'invoice', invoiceRecipientName: 'Club'}, {timeoutMs: 90000});
      });

      it('posts the payment methods a chosen online payment is limited to', async () => {
        request.mockResolvedValue({method: 'checkout', paymentId: ID, checkoutUrl: STRIPE_URL});

        await choosePayment(KEY, {method: 'checkout', paymentMethodTypes: ['twint']});

        expect(request.mock.calls[0][3]).toEqual({method: 'checkout', paymentMethodTypes: ['twint']});
      });

      it('sends nothing but the method for other methods', async () => {
        request.mockResolvedValue({method: 'card', paymentId: ID});
        await choosePayment(KEY, {method: 'card', invoiceRecipientName: 'Club', paymentMethodTypes: ['twint'], amount: 1} as any);
        expect(request.mock.calls[0][3]).toEqual({method: 'card'});
      });

      it('refuses an invalid key before any request', async () => {
        await expect(choosePayment('a/b', {method: 'cash'})).rejects.toThrow('Invalid movement key');
        expect(request).not.toHaveBeenCalled();
      });

      it('keeps a valid payment id and a safe checkout URL', async () => {
        request.mockResolvedValue({method: 'checkout', paymentId: ID, checkoutUrl: STRIPE_URL});
        await expect(choosePayment(KEY, {method: 'checkout'})).resolves.toEqual({
          method: 'checkout', paymentId: ID, checkoutUrl: STRIPE_URL,
        });
      });

      it('drops a payment id that is not a push id', async () => {
        request.mockResolvedValue({method: 'card', paymentId: '../settings'});
        const answer = await choosePayment(KEY, {method: 'card'});
        expect(answer).toEqual({method: 'card'});
        expect(answer).not.toHaveProperty('paymentId');
      });

      it.each([
        ['http', 'http://evil.example.com/'],
        ['javascript', 'javascript:alert(1)'],
        ['a user', 'https://user@evil.example.com/'],
        ['no string', 42],
      ])('answers a checkout URL over %s as null', async (label, checkoutUrl) => {
        request.mockResolvedValue({method: 'checkout', paymentId: ID, checkoutUrl});
        await expect(choosePayment(KEY, {method: 'checkout'})).resolves.toEqual({
          method: 'checkout', paymentId: ID, checkoutUrl: null,
        });
      });

      it('keeps a checkout URL of null', async () => {
        request.mockResolvedValue({method: 'checkout', paymentId: ID, checkoutUrl: null});
        await expect(choosePayment(KEY, {method: 'checkout'})).resolves.toEqual({
          method: 'checkout', paymentId: ID, checkoutUrl: null,
        });
      });

      it.each([
        ['no object', null],
        ['no method', {}],
        ['a method that is no string', {method: 1}],
      ])('refuses an answer with %s', async (label, answer) => {
        request.mockResolvedValue(answer);
        await expect(choosePayment(KEY, {method: 'cash'})).rejects.toThrow('Malformed payment answer');
      });

      it('passes a timeout on without trying again', async () => {
        const error = abortError();
        request.mockRejectedValue(error);
        await expect(choosePayment(KEY, {method: 'card'})).rejects.toBe(error);
        expect(request).toHaveBeenCalledTimes(1);
      });
    });

    describe('loadPaymentStatus', () => {
      it('reads the status of the payment with a timeout of 15 s', async () => {
        request.mockResolvedValue({status: 'pending', method: 'card'});

        await expect(loadPaymentStatus(KEY, ID)).resolves.toEqual({status: 'pending', method: 'card'});

        expect(request).toHaveBeenCalledWith('GET', `${PAYMENT_PATH}/${ID}`, 'id-token', undefined, {timeoutMs: 15000});
      });

      it('keeps a safe checkout URL', async () => {
        request.mockResolvedValue({status: 'pending', method: 'checkout', checkoutUrl: STRIPE_URL});
        await expect(loadPaymentStatus(KEY, ID)).resolves.toEqual({
          status: 'pending', method: 'checkout', checkoutUrl: STRIPE_URL,
        });
      });

      it('drops an unsafe checkout URL', async () => {
        request.mockResolvedValue({status: 'pending', method: 'checkout', checkoutUrl: 'http://evil.example.com/'});
        const view = await loadPaymentStatus(KEY, ID);
        expect(view).toEqual({status: 'pending', method: 'checkout'});
        expect(view).not.toHaveProperty('checkoutUrl');
      });

      it.each(['pending', 'success', 'failure', 'cancelled'])('keeps the status %s', async status => {
        request.mockResolvedValue({status, method: 'card'});
        expect((await loadPaymentStatus(KEY, ID)).status).toBe(status);
      });

      it.each([['inprogress'], [''], [null], [undefined]])('answers an unknown status %p as pending', async status => {
        request.mockResolvedValue({status, method: 'card'});
        expect((await loadPaymentStatus(KEY, ID)).status).toBe('pending');
      });

      it.each([
        ['no object', null],
        ['an unknown method', {status: 'pending', method: 'cash'}],
        ['no method', {status: 'pending'}],
      ])('refuses an answer with %s', async (label, answer) => {
        request.mockResolvedValue(answer);
        await expect(loadPaymentStatus(KEY, ID)).rejects.toThrow('Malformed payment answer');
      });

      it.each([
        ['19 characters', ID.slice(1)],
        ['a slash', '-Nabc123_XYZ-def456/'],
        ['a dot', '-Nabc123_XYZ-def456.'],
        ['an empty id', ''],
      ])('refuses a payment id with %s before any request', async (label, id) => {
        await expect(loadPaymentStatus(KEY, id)).rejects.toThrow('Invalid payment id');
        expect(request).not.toHaveBeenCalled();
      });

      it('refuses an invalid key before any request', async () => {
        await expect(loadPaymentStatus('a/b', ID)).rejects.toThrow('Invalid movement key');
        expect(request).not.toHaveBeenCalled();
      });
    });

    describe('cancelPayment', () => {
      it('posts the cancellation without a body and with a timeout of 15 s', async () => {
        request.mockResolvedValue({status: 'cancelled', method: 'card'});

        await expect(cancelPayment(KEY, ID)).resolves.toEqual({status: 'cancelled', method: 'card'});

        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith('POST', `${PAYMENT_PATH}/${ID}/cancel`, 'id-token', undefined, {timeoutMs: 15000});
      });

      it('answers a payment that succeeded meanwhile', async () => {
        request.mockResolvedValue({status: 'success', method: 'card'});
        await expect(cancelPayment(KEY, ID)).resolves.toEqual({status: 'success', method: 'card'});
      });

      it('refuses an invalid id or key before any request', async () => {
        await expect(cancelPayment(KEY, 'abc')).rejects.toThrow('Invalid payment id');
        await expect(cancelPayment('../x', ID)).rejects.toThrow('Invalid movement key');
        expect(request).not.toHaveBeenCalled();
      });

      it('refuses a malformed answer', async () => {
        request.mockResolvedValue({status: 'cancelled', method: 'invoice'});
        await expect(cancelPayment(KEY, ID)).rejects.toThrow('Malformed payment answer');
      });
    });

    describe('isPaymentUnavailable', () => {
      it.each([
        ['404 not-found', new AppApiError('x', 404, 'not-found'), true],
        ['403 forbidden', new AppApiError('x', 403, 'forbidden'), true],
        ['403 without reason', new AppApiError('x', 403, null), true],
        ['404 without reason', new AppApiError('x', 404, null), false],
        ['500', new AppApiError('x', 500, 'internal'), false],
        ['409 already-paid', new AppApiError('x', 409, 'already-paid'), false],
        ['a TypeError', new TypeError('Failed to fetch'), false],
        ['undefined', undefined, false],
      ])('answers %s with %s', (label, error, expected) => {
        expect(isPaymentUnavailable(error)).toBe(expected);
      });
    });

    describe('isRequestTimeout', () => {
      it('recognizes the AbortError of an expired request', () => {
        expect(isRequestTimeout(abortError())).toBe(true);
        expect(isRequestTimeout(new DOMException('aborted', 'AbortError'))).toBe(true);
      });

      it.each([
        ['a TypeError', new TypeError('Failed to fetch')],
        ['an API refusal', new AppApiError('x', 504, null)],
        ['a string', 'AbortError'],
        ['null', null],
      ])('does not take %s for a timeout', (label, error) => {
        expect(isRequestTimeout(error)).toBe(false);
      });
    });

    describe('isSafeCheckoutUrl', () => {
      it('accepts an https URL, its fragment included, up to 2048 characters', () => {
        const base = 'https://pay.example.com/';
        expect(isSafeCheckoutUrl(STRIPE_URL)).toBe(true);
        expect(isSafeCheckoutUrl(base + 'a'.repeat(2048 - base.length))).toBe(true);
      });

      it.each([
        ['http', 'http://checkout.stripe.com/c/pay/cs_test_1'],
        ['javascript', 'javascript:alert(1)'],
        ['data', 'data:text/html,<script>alert(1)</script>'],
        ['protocol-relative', '//evil.example.com'],
        ['user and password', 'https://u:p@x.com'],
        ['a user', 'https://user@x.com'],
        ['2049 characters', `https://pay.example.com/${'a'.repeat(2049 - 'https://pay.example.com/'.length)}`],
        ['an invalid URL', 'https://'],
        ['an empty string', ''],
        ['a relative path', '/checkout'],
        ['a number', 42],
        ['null', null],
        ['undefined', undefined],
        ['an object', {href: STRIPE_URL}],
      ])('refuses %s', (label, value) => {
        expect(isSafeCheckoutUrl(value)).toBe(false);
      });
    });

    it('no longer touches the database', () => {
      const remote = require('./remote');
      expect(remote.create).toBeUndefined();
      expect(remote.update).toBeUndefined();
    });
  });
});
