import React from 'react';
import {act, render} from '@testing-library/react';
import {Provider} from 'react-redux';
import {applyMiddleware, combineReducers, createStore} from 'redux';
import createSagaMiddleware from 'redux-saga';
import {ThemeProvider} from 'styled-components';
import {MemoryRouter, Route, Routes} from 'react-router-dom';

jest.mock('react-i18next', () => ({
  withTranslation: () => (Component: any) => (props: any) => <Component {...props} t={(key: string) => key}/>,
  Trans: ({i18nKey}: {i18nKey: string}) => <>{i18nKey}</>,
  useTranslation: () => ({t: (key: string) => key}),
  initReactI18next: {type: '3rdParty', init: () => {}},
}));
jest.mock('../components/wizards/ArrivalWizard/Finish/FinishActions', () => ({__esModule: true, default: () => null}));
jest.mock('../components/VerticalHeaderLayout', () => ({__esModule: true, default: ({children}: any) => <>{children}</>}));
jest.mock('../components/MaterialIcon', () => ({__esModule: true, default: () => null}));
jest.mock('../modules/ui/arrivalPayment/remote', () => ({
  ...jest.requireActual('../modules/ui/arrivalPayment/remote'),
  loadPayment: jest.fn(),
  choosePayment: jest.fn(),
}));

import ArrivalPaymentPageContainer from './ArrivalPaymentPageContainer';
import arrivalPayment, {sagas} from '../modules/ui/arrivalPayment';
import * as remote from '../modules/ui/arrivalPayment/remote';

(global as any).__CONF__ = {};

const theme: any = {colors: {main: '#003863', background: '#fafafa', danger: '#e00f00'}};
const KEY = '-Nabc123_XYZ-def4567';

// The payment page as the kiosk opens it from the checkout page: a new
// page load, so no wizard and no movement in the store.
async function returnFromCheckout(search: string) {
  const sagaMiddleware = createSagaMiddleware();
  const dispatched: string[] = [];
  const store = createStore(
    combineReducers({
      auth: () => ({data: {uid: 'kiosk', kiosk: true, guest: false}}),
      settings: () => ({lockDate: {loading: true, date: null}}),
      ui: combineReducers({arrivalPayment, wizard: () => ({initialized: false, values: null})}),
    }),
    applyMiddleware(sagaMiddleware, () => next => (action: any) => {
      dispatched.push(action.type);
      return next(action);
    })
  );
  sagaMiddleware.run(sagas);
  render(
    <Provider store={store}>
      <ThemeProvider theme={theme}>
        <MemoryRouter initialEntries={[`/arrival/${KEY}/payment${search}`]}>
          <Routes>
            <Route path="/arrival/:key/payment" element={<ArrivalPaymentPageContainer/>}/>
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </Provider>
  );
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
  return dispatched;
}

const cy = (name: string) => document.querySelector(`[data-cy="${name}"]`);

describe('containers', () => {
  describe('the return of a kiosk from the online payment', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      (remote.loadPayment as jest.Mock).mockResolvedValue({
        due: true, amount: 30, currency: 'CHF', options: [{method: 'checkout'}, {method: 'cash'}], state: 'pending',
      });
    });

    it('says that the payment succeeded', async () => {
      const dispatched = await returnFromCheckout('?success=true');

      expect(remote.loadPayment).toHaveBeenCalledWith(KEY);
      expect(cy('payment-completed')!.getAttribute('data-method')).toBe('checkout');
      expect(dispatched).not.toContain('EDIT_MOVEMENT');
    });

    it('offers the methods again after a cancelled payment', async () => {
      const dispatched = await returnFromCheckout('?cancel=true');

      expect(cy('payment-notice')!.getAttribute('data-notice')).toBe('checkoutCancelled');
      expect(cy('payment-method-1')).not.toBeNull();
      expect(remote.choosePayment).not.toHaveBeenCalled();
      expect(dispatched).not.toContain('EDIT_MOVEMENT');
    });
  });
});
