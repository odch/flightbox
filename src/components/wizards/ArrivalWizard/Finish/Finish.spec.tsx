import React from 'react';
import {render, fireEvent} from '@testing-library/react';
import {Provider} from 'react-redux';
import {ThemeProvider} from 'styled-components';
import {MemoryRouter} from 'react-router-dom';

jest.mock('react-i18next', () => ({
  withTranslation: () => (Component: any) => {
    const Wrapped = (props: any) => (
      <Component {...props} t={(key: string, opts?: any) => opts ? `${key}:${JSON.stringify(opts)}` : key}/>
    );
    Wrapped.displayName = `withTranslation(${Component.displayName || Component.name})`;
    return Wrapped;
  },
  Trans: ({i18nKey}: {i18nKey: string}) => <>{i18nKey}</>,
  useTranslation: () => ({
    t: (key: string, opts?: any) => opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
  initReactI18next: {type: '3rdParty', init: () => {}},
}));

// The parts of the finish page with their own tests: the payment choice
// (a container), the actions after the movement and the fee table.
jest.mock('../../../../containers/PaymentMethodContainer', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((props: any) => React.createElement('div', {'data-testid': 'payment-method', 'data-item-key': props.itemKey})),
  };
});
jest.mock('./FinishActions', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn(() => React.createElement('div', {'data-testid': 'finish-actions'})),
  };
});
jest.mock('./Fees', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((props: any) => React.createElement('div', {'data-testid': 'fees', 'data-total': props.fees.totalGross})),
  };
});

import Finish from './Finish';
import PaymentMethodContainer from '../../../../containers/PaymentMethodContainer';
import {HeadingType} from '../../MovementWizard';
import {getFromItemKey} from '../../../../util/reference-number';

(global as any).__CONF__ = {};

const theme: any = {colors: {main: '#003863', background: '#fafafa', danger: '#e00f00'}};

const KEY = '-Nk';

const FEES = {
  landings: 1,
  landingFeeSingle: 30,
  landingFeeTotal: 30,
  goArounds: 0,
  totalNet: 27.85,
  vat: 2.15,
  roundingDifference: 0,
  totalGross: 30,
};

const loaded = (fields: Record<string, unknown> = {}) => ({
  status: 'loaded',
  key: KEY,
  due: true,
  amount: 30,
  currency: 'CHF',
  options: [{method: 'cash'}],
  state: 'open',
  ...fields,
});

const makeStore = () => {
  const actions: any[] = [];
  return {
    getState: () => ({ui: {arrivalPayment: {payment: {status: 'idle'}}}}),
    dispatch: (action: any) => {
      actions.push(action);
      return action;
    },
    subscribe: () => () => {},
    actions,
  };
};

const renderFinish = (props: Record<string, unknown>) => {
  const store = makeStore();
  const finish = jest.fn();
  const createMovementFromMovement = jest.fn();
  const view = render(
    <Provider store={store as any}>
      <ThemeProvider theme={theme}>
        <MemoryRouter>
          <Finish
            {...{
              itemKey: KEY,
              headingType: HeadingType.CREATED,
              fees: FEES,
              finish,
              createMovementFromMovement,
              ...props,
            } as any}
          />
        </MemoryRouter>
      </ThemeProvider>
    </Provider>
  );
  return {...view, store};
};

describe('components', () => {
  describe('ArrivalWizard', () => {
    describe('Finish', () => {
      beforeEach(() => {
        jest.clearAllMocks();
      });

      describe('while the payment loads', () => {
        it.each([
          ['idle', {status: 'idle'}],
          ['loading', {status: 'loading', key: KEY}],
          ['loaded for another arrival', loaded({key: '-Nother'})],
          ['failed for another arrival', {status: 'failed', key: '-Nother'}],
        ])('shows the loading message (%s)', (label, payment) => {
          const {getByText, queryByTestId} = renderFinish({payment});

          expect(getByText('common.loading')).toBeTruthy();
          expect(queryByTestId('payment-method')).toBeNull();
          expect(queryByTestId('finish-actions')).toBeNull();
          expect(document.querySelector('[data-cy=payment-load-failed]')).toBeNull();
        });
      });

      describe('when the payment could not be loaded', () => {
        it('says so, offers to try again and lets the user finish', () => {
          const {getByText, getByTestId, queryByTestId, store} = renderFinish({payment: {status: 'failed', key: KEY}});

          expect(getByText('arrival.created')).toBeTruthy();
          const message = document.querySelector('[data-cy=payment-load-failed]');
          expect(message).not.toBeNull();
          expect(message!.textContent).toContain('arrival.payment.loadFailed');
          expect(getByTestId('finish-actions')).toBeTruthy();
          expect(queryByTestId('payment-method')).toBeNull();

          const retry = document.querySelector('[data-cy=payment-retry]') as HTMLElement;
          expect(retry).not.toBeNull();
          expect(retry.textContent).toContain('arrival.payment.retry');
          fireEvent.click(retry);

          expect(store.actions).toEqual([{type: 'ARRIVAL_PAYMENT_LOAD', payload: {key: KEY}}]);
        });
      });

      describe('without a payment', () => {
        it.each([
          ['unavailable', {status: 'unavailable', key: KEY}],
          ['not due', loaded({due: false, amount: null, options: []})],
        ])('shows the finish actions only (%s)', (label, payment) => {
          const {getByTestId, queryByTestId, queryByText} = renderFinish({payment});

          expect(getByTestId('finish-actions')).toBeTruthy();
          expect(queryByTestId('payment-method')).toBeNull();
          expect(queryByTestId('fees')).toBeNull();
          expect(queryByText('common.loading')).toBeNull();
          expect(queryByText(/arrival\.referenceNumber/)).toBeNull();
          expect(document.querySelector('[data-cy=payment-load-failed]')).toBeNull();
        });

        it('says why nothing can be paid when the payment is unavailable', () => {
          const {getByText} = renderFinish({payment: {status: 'unavailable', key: KEY}});

          const message = document.querySelector('[data-cy=payment-unavailable]');
          expect(message).not.toBeNull();
          expect(message!.textContent).toContain('arrival.payment.unavailable');
          expect(getByText('arrival.created')).toBeTruthy();
        });

        it('says nothing more when no fee is due', () => {
          renderFinish({payment: loaded({due: false, amount: null, options: []})});
          expect(document.querySelector('[data-cy=payment-unavailable]')).toBeNull();
        });
      });

      describe('with a payment due', () => {
        it('shows the reference number, the fees and the payment choice', () => {
          const {getByText, getByTestId, queryByTestId} = renderFinish({payment: loaded()});

          expect(getByText(`arrival.referenceNumber:${JSON.stringify({number: getFromItemKey(KEY)})}`)).toBeTruthy();
          expect(getByTestId('fees').getAttribute('data-total')).toBe('30');
          expect(document.querySelector('[data-cy=payment-amount]')).toBeNull();
          expect(getByTestId('payment-method').getAttribute('data-item-key')).toBe(KEY);
          expect(queryByTestId('finish-actions')).toBeNull();
        });

        it('shows the amount of the server instead of the fees when they differ', () => {
          const {getByTestId, queryByTestId} = renderFinish({payment: loaded({amount: 42.5})});

          expect(queryByTestId('fees')).toBeNull();
          const amount = document.querySelector('[data-cy=payment-amount]');
          expect(amount).not.toBeNull();
          expect(amount!.textContent).toBe(`arrival.payment.amountDue:${JSON.stringify({amount: '42.50'})}`);
          expect(getByTestId('payment-method')).toBeTruthy();
        });

        it('shows the amount of the server when the wizard has no fees', () => {
          renderFinish({payment: loaded({amount: 30}), fees: {landings: 1, goArounds: 0}});

          expect(document.querySelector('[data-cy=payment-amount]')!.textContent)
            .toBe(`arrival.payment.amountDue:${JSON.stringify({amount: '30.00'})}`);
        });

        it('hands the arrival and the finish callbacks to the payment choice', () => {
          const {store} = renderFinish({payment: loaded()});
          const props = (PaymentMethodContainer as unknown as jest.Mock).mock.calls[0][0];

          expect(props.itemKey).toBe(KEY);
          expect(typeof props.finish).toBe('function');
          expect(typeof props.createMovementFromMovement).toBe('function');
          for (const removed of ['amount', 'email', 'immatriculation', 'landings', 'landingFeeSingle',
            'enabledPaymentMethods', 'invoiceRecipientNames']) {
            expect(props).not.toHaveProperty(removed);
          }
          expect(store.actions).toEqual([]);
        });
      });

      describe('after an update', () => {
        it.each([
          ['idle', {status: 'idle'}],
          ['loaded and due', loaded()],
        ])('shows the finish actions and no payment (%s)', (label, payment) => {
          const {getByText, getByTestId, queryByTestId, store} = renderFinish({
            payment, isUpdate: true, headingType: HeadingType.UPDATED,
          });

          expect(getByText('arrival.updated')).toBeTruthy();
          expect(getByTestId('finish-actions')).toBeTruthy();
          expect(queryByTestId('payment-method')).toBeNull();
          expect(store.actions).toEqual([]);
        });
      });
    });
  });
});
