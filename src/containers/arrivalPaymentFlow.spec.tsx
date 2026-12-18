import React from 'react';
import {act, render} from '@testing-library/react';
import {Provider} from 'react-redux';
import {applyMiddleware, combineReducers, createStore} from 'redux';
import createSagaMiddleware from 'redux-saga';
import {ThemeProvider} from 'styled-components';
import {MemoryRouter} from 'react-router-dom';

jest.mock('react-i18next', () => ({
  withTranslation: () => (Component: any) => {
    const Wrapped = (props: any) => <Component {...props} t={(key: string) => key}/>;
    Wrapped.displayName = `withTranslation(${Component.displayName || Component.name})`;
    return Wrapped;
  },
  Trans: ({i18nKey}: {i18nKey: string}) => <>{i18nKey}</>,
  useTranslation: () => ({t: (key: string) => key}),
  initReactI18next: {type: '3rdParty', init: () => {}},
}));

jest.mock('../components/wizards/ArrivalWizard/Finish/FinishActions', () => {
  const React = require('react');
  return {__esModule: true, default: () => React.createElement('div', {'data-testid': 'finish-actions'})};
});
jest.mock('../components/wizards/ArrivalWizard/Finish/Fees', () => {
  const React = require('react');
  return {__esModule: true, default: () => React.createElement('div', {'data-testid': 'fees'})};
});
jest.mock('../components/MaterialIcon', () => ({__esModule: true, default: () => null}));

// The requests of the payment; the checks on their answers stay real.
jest.mock('../modules/ui/arrivalPayment/remote', () => ({
  ...jest.requireActual('../modules/ui/arrivalPayment/remote'),
  loadPayment: jest.fn(),
  choosePayment: jest.fn(),
  loadPaymentStatus: jest.fn(),
  cancelPayment: jest.fn(),
}));

import ArrivalFinishContainer from './ArrivalFinishContainer';
import arrivalPayment, {sagas} from '../modules/ui/arrivalPayment';
import * as remote from '../modules/ui/arrivalPayment/remote';
import {AppApiError} from '../util/appApi';
import {HeadingType} from '../components/wizards/MovementWizard';

(global as any).__CONF__ = {};

const theme: any = {colors: {main: '#003863', background: '#fafafa', danger: '#e00f00'}};
const KEY = '-Nabc123_XYZ-def4567';

const onlyCheckout = (state: string) => ({
  due: true, amount: 30, currency: 'CHF', options: [{method: 'checkout'}], state,
});

const abortError = () => Object.assign(new Error('The operation was aborted'), {name: 'AbortError'});

// The finish page of the arrival on a store with the real payment reducer
// and sagas; only the requests are stubbed.
function renderPaymentPage() {
  const sagaMiddleware = createSagaMiddleware();
  const store = createStore(
    combineReducers({
      ui: combineReducers({
        arrivalPayment,
        wizard: () => ({values: {key: KEY}}),
      }),
    }),
    applyMiddleware(sagaMiddleware)
  );
  const task = sagaMiddleware.run(sagas);
  const view = render(
    <Provider store={store}>
      <ThemeProvider theme={theme}>
        <MemoryRouter initialEntries={[`/arrival/${KEY}/payment`]}>
          <ArrivalFinishContainer {...{headingType: HeadingType.CREATED, finish: jest.fn()} as any}/>
        </MemoryRouter>
      </ThemeProvider>
    </Provider>
  );
  return {...view, store, task};
}

// The stubbed requests answer on the next turn of the event loop, as a
// real request would; settle lets a bounded number of them answer.
const later = <T, >(answer: () => T) => new Promise<T>((resolve, reject) => setTimeout(() => {
  try {
    resolve(answer());
  } catch (e) {
    reject(e);
  }
}, 0));

const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
};

describe('containers', () => {
  describe('the payment on the finish page of an arrival', () => {
    const loadPayment = remote.loadPayment as jest.Mock;
    const choosePayment = remote.choosePayment as jest.Mock;

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('chooses the only option once, and not again after a choice without answer', async () => {
      loadPayment
        .mockImplementationOnce(() => later(() => onlyCheckout('open')))
        // The server recorded the online payment before the answer was lost.
        .mockImplementation(() => later(() => onlyCheckout('pending')));
      choosePayment.mockImplementation(() => later(() => {
        throw abortError();
      }));

      const {store, task, unmount} = renderPaymentPage();
      await settle();

      expect(loadPayment).toHaveBeenCalledTimes(2);
      expect(choosePayment).toHaveBeenCalledTimes(1);
      expect(store.getState().ui.arrivalPayment.payment).toMatchObject({status: 'loaded', state: 'pending'});
      // An online payment: the pilot has no card reader to check.
      expect(store.getState().ui.arrivalPayment.notice).toBe('unknownChoice');
      expect(document.querySelector('[data-cy="payment-notice"]')!.getAttribute('data-notice')).toBe('unknownChoice');
      expect(task.isRunning()).toBe(true);
      unmount();
    });

    it('chooses the only option once, and not again after the server refused it', async () => {
      loadPayment.mockImplementation(() => later(() => onlyCheckout('open')));
      choosePayment.mockImplementation(() => later(() => {
        throw new AppApiError('not offered', 400, 'method-not-offered');
      }));

      const {store, unmount} = renderPaymentPage();
      await settle();

      expect(loadPayment).toHaveBeenCalledTimes(2);
      expect(choosePayment).toHaveBeenCalledTimes(1);
      expect(store.getState().ui.arrivalPayment.notice).toBe('chooseFailed');
      expect(document.querySelector('[data-cy="payment-notice"]')!.getAttribute('data-notice')).toBe('chooseFailed');
      expect(document.querySelector('[data-cy="payment-method-0"]')).not.toBeNull();
      unmount();
    });

    it('chooses the only option again for the next arrival', async () => {
      loadPayment.mockImplementation(() => later(() => onlyCheckout('open')));
      choosePayment.mockImplementation(() => later(() => {
        throw new AppApiError('not offered', 400, 'method-not-offered');
      }));

      const first = renderPaymentPage();
      await settle();
      first.unmount();
      const second = renderPaymentPage();
      await settle();

      expect(choosePayment).toHaveBeenCalledTimes(2);
      second.unmount();
    });
  });
});
