import React from 'react';
import {render, fireEvent} from '@testing-library/react';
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
    t: (key: string | string[], opts?: any) => opts ? `${key}:${JSON.stringify(opts)}` : ([] as string[]).concat(key).join('|'),
  }),
  initReactI18next: {type: '3rdParty', init: () => {}},
}));

jest.mock('./FinishActions', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn(() => React.createElement('div', {'data-testid': 'finish-actions'})),
  };
});

jest.mock('../../../MaterialIcon', () => ({
  __esModule: true,
  default: ({icon}: any) => <span data-testid="icon" data-icon={icon}/>,
}));

import PaymentMethod from './PaymentMethod';
import {Step} from '../../../../modules/ui/arrivalPayment';

const theme: any = {colors: {main: '#003863', background: '#fafafa', danger: '#e00f00'}};

const KEY = '-Nk';

const payment = (fields: Record<string, unknown> = {}) => ({
  status: 'loaded',
  key: KEY,
  due: true,
  amount: 30,
  currency: 'CHF',
  options: [
    {method: 'cash'},
    {method: 'checkout'},
    {method: 'invoice', invoiceRecipientName: 'Club'},
    {method: 'twint_external'},
  ],
  state: 'open',
  ...fields,
});

const renderPaymentMethod = (props: Record<string, unknown> = {}, search = '') => {
  const callbacks = {
    selectOption: jest.fn(),
    choosePayment: jest.fn(),
    cancelCardPayment: jest.fn(),
    setMethod: jest.fn(),
    setStep: jest.fn(),
    loadPayment: jest.fn(),
    finish: jest.fn(),
    createMovementFromMovement: jest.fn(),
  };
  const allProps: any = {
    itemKey: KEY,
    payment: payment(),
    selected: null,
    method: null,
    step: Step.OPTIONS,
    notice: null,
    submitting: false,
    ...callbacks,
    ...props,
  };
  const view = render(
    <ThemeProvider theme={theme}>
      <MemoryRouter initialEntries={[`/arrival/${KEY}/payment${search}`]}>
        <PaymentMethod {...allProps}/>
      </MemoryRouter>
    </ThemeProvider>
  );
  const rerender = (changed: Record<string, unknown>) => {
    Object.assign(allProps, changed);
    view.rerender(
      <ThemeProvider theme={theme}>
        <MemoryRouter initialEntries={[`/arrival/${KEY}/payment${search}`]}>
          <PaymentMethod {...allProps}/>
        </MemoryRouter>
      </ThemeProvider>
    );
  };
  return {...view, ...callbacks, rerender};
};

const cy = (name: string) => document.querySelector(`[data-cy="${name}"]`) as HTMLElement | null;

describe('components', () => {
  describe('ArrivalWizard', () => {
    describe('PaymentMethod', () => {
      beforeEach(() => {
        jest.clearAllMocks();
      });

      describe('the options', () => {
        it('lists the options of the server by their index, with their labels', () => {
          renderPaymentMethod();

          expect(cy('payment-method-0')!.textContent).toBe('paymentMethods.cash');
          expect(cy('payment-method-1')!.textContent).toBe('arrival.payment.checkoutCta');
          expect(cy('payment-method-2')!.textContent)
            .toBe(`arrival.payment.invoice:${JSON.stringify({recipient: 'Club'})}`);
          expect(cy('payment-method-3')!.textContent).toBe('paymentMethods.twint_external');
          expect(cy('payment-method-4')).toBeNull();
        });

        // With several keys t takes the first that has a text
        it.each([
          ['one payment method', ['twint'], ['arrival.payment.checkoutTypes.twint', 'arrival.payment.checkoutCta']],
          ['several payment methods', ['twint', 'paypal'], ['arrival.payment.checkoutCta']],
        ])('names an online payment limited to %s', (label, paymentMethodTypes, keys) => {
          renderPaymentMethod({payment: payment({options: [{method: 'card'}, {method: 'checkout', paymentMethodTypes}]})});

          expect(cy('payment-method-1')!.textContent).toBe(keys.join('|'));
        });

        it('chooses the online payment that was selected among several', () => {
          const options = [
            {method: 'checkout', paymentMethodTypes: ['twint']},
            {method: 'checkout', paymentMethodTypes: ['paypal']},
          ];
          const {choosePayment} = renderPaymentMethod({payment: payment({options}), selected: '1'});

          fireEvent.click(cy('next-button')!);

          expect(choosePayment).toHaveBeenCalledWith(KEY, options[1]);
        });

        it('selects an option by its index', () => {
          const {selectOption} = renderPaymentMethod();

          fireEvent.click(cy('payment-method-2')!);

          expect(selectOption).toHaveBeenCalledWith('2');
        });

        it('keeps Next disabled until an option is selected', () => {
          const {choosePayment} = renderPaymentMethod();

          const next = cy('next-button') as HTMLButtonElement;
          expect(next.disabled).toBe(true);
          fireEvent.click(next);
          expect(choosePayment).not.toHaveBeenCalled();
        });

        it('chooses the selected option of the server', () => {
          const {choosePayment} = renderPaymentMethod({selected: '2'});

          const next = cy('next-button') as HTMLButtonElement;
          expect(next.disabled).toBe(false);
          fireEvent.click(next);

          expect(choosePayment).toHaveBeenCalledTimes(1);
          expect(choosePayment).toHaveBeenCalledWith(KEY, {method: 'invoice', invoiceRecipientName: 'Club'});
        });

        it('keeps Next disabled while the choice is being sent', () => {
          const {choosePayment} = renderPaymentMethod({selected: '0', submitting: true});

          const next = cy('next-button') as HTMLButtonElement;
          expect(next.disabled).toBe(true);
          fireEvent.click(next);
          expect(choosePayment).not.toHaveBeenCalled();
        });

        it('chooses nothing by itself among several options', () => {
          const {choosePayment, setStep} = renderPaymentMethod();
          expect(choosePayment).not.toHaveBeenCalled();
          expect(setStep).not.toHaveBeenCalled();
        });
      });

      describe('a single option', () => {
        it.each(['open', 'pending'])('is chosen once on mount (state %s)', state => {
          const only = payment({options: [{method: 'cash'}], state});
          const {choosePayment, rerender} = renderPaymentMethod({payment: only});

          expect(choosePayment).toHaveBeenCalledTimes(1);
          expect(choosePayment).toHaveBeenCalledWith(KEY, {method: 'cash'});

          rerender({submitting: true, method: 'cash'});
          rerender({submitting: false, method: 'cash', step: Step.COMPLETED});
          expect(choosePayment).toHaveBeenCalledTimes(1);
        });

        it('is not chosen again once a choice was made for this arrival', () => {
          const only = payment({options: [{method: 'checkout'}], state: 'pending'});
          const {choosePayment} = renderPaymentMethod({payment: only, autoChosenFor: KEY});
          expect(choosePayment).not.toHaveBeenCalled();
        });

        it('keeps the notice of the last choice and lets the user choose it again', () => {
          const only = payment({options: [{method: 'checkout'}], state: 'pending'});
          const {choosePayment, selectOption} = renderPaymentMethod({payment: only, autoChosenFor: KEY, notice: 'unknown'});

          expect(selectOption).not.toHaveBeenCalled();
          expect(cy('payment-notice')!.getAttribute('data-notice')).toBe('unknown');
          const next = cy('next-button') as HTMLButtonElement;
          expect(next.disabled).toBe(false);
          fireEvent.click(next);
          expect(choosePayment).toHaveBeenCalledWith(KEY, {method: 'checkout'});
        });

        it('is chosen when the choice made was for another arrival', () => {
          const only = payment({options: [{method: 'cash'}]});
          const {choosePayment} = renderPaymentMethod({payment: only, autoChosenFor: '-Nother'});
          expect(choosePayment).toHaveBeenCalledWith(KEY, {method: 'cash'});
        });

        it.each(['paid', 'arranged'])('is not chosen when the fee is %s', state => {
          const {choosePayment} = renderPaymentMethod({payment: payment({options: [{method: 'cash'}], state})});
          expect(choosePayment).not.toHaveBeenCalled();
        });
      });

      describe('back from the checkout', () => {
        it('shows the success without choosing', () => {
          const {choosePayment, setMethod, setStep} = renderPaymentMethod(
            {payment: payment({options: [{method: 'checkout'}]})}, '?success=true');

          expect(setMethod).toHaveBeenCalledWith('checkout');
          expect(setStep).toHaveBeenCalledWith(Step.COMPLETED);
          expect(choosePayment).not.toHaveBeenCalled();
        });
      });

      describe('back from a cancelled checkout', () => {
        it('does not send the pilot to the checkout again', () => {
          const only = payment({options: [{method: 'checkout'}], state: 'pending'});
          const {choosePayment, setStep} = renderPaymentMethod({payment: only}, '?cancel=true');

          expect(choosePayment).not.toHaveBeenCalled();
          expect(setStep).not.toHaveBeenCalled();
          expect(cy('payment-method-0')).not.toBeNull();
        });

        it('says that the checkout was cancelled and lets the pilot choose again', () => {
          const only = payment({options: [{method: 'checkout'}], state: 'pending'});
          const {choosePayment} = renderPaymentMethod({payment: only}, '?cancel=true');

          const notice = cy('payment-notice');
          expect(notice).not.toBeNull();
          expect(notice!.getAttribute('data-notice')).toBe('checkoutCancelled');
          expect(notice!.textContent).toBe('arrival.payment.checkoutCancelled');
          fireEvent.click(cy('next-button') as HTMLButtonElement);
          expect(choosePayment).toHaveBeenCalledWith(KEY, {method: 'checkout'});
        });

        it('shows the notice of a later choice instead', () => {
          const only = payment({options: [{method: 'checkout'}], state: 'pending'});
          renderPaymentMethod({payment: only, notice: 'chooseFailed'}, '?cancel=true');

          expect(cy('payment-notice')!.getAttribute('data-notice')).toBe('chooseFailed');
        });
      });

      describe('a completed payment', () => {
        it.each(['cash', 'twint_external', 'card_external', 'checkout', 'card', 'invoice'])(
          'shows the completion of %s and the finish actions', method => {
            const {getByTestId} = renderPaymentMethod({step: Step.COMPLETED, method});

            const completed = cy('payment-completed');
            expect(completed).not.toBeNull();
            expect(completed!.getAttribute('data-method')).toBe(method);
            expect(getByTestId('finish-actions')).toBeTruthy();
            expect(cy('next-button')).toBeNull();
          });

        it('shows the success heading for a terminal payment', () => {
          const {getByText} = renderPaymentMethod({step: Step.COMPLETED, method: 'card'});
          expect(getByText('arrival.payment.success')).toBeTruthy();
        });
      });

      describe('no option', () => {
        it.each([null, 'feeNotComputable'])(
          'says that the fee cannot be paid here and offers the finish actions (notice %s)', notice => {
            const {getByTestId, choosePayment} = renderPaymentMethod({payment: payment({options: []}), notice});

            const unavailable = cy('payment-unavailable');
            expect(unavailable).not.toBeNull();
            expect(unavailable!.textContent).toBe('arrival.payment.unavailable');
            expect(getByTestId('finish-actions')).toBeTruthy();
            expect(cy('payment-notice')).toBeNull();
            expect(cy('next-button')).toBeNull();
            expect(cy('payment-method-0')).toBeNull();
            expect(choosePayment).not.toHaveBeenCalled();
          });
      });

      describe('a fee settled before', () => {
        it.each(['paid', 'arranged'])('says that it is %s and offers the finish actions', state => {
          const {getByTestId} = renderPaymentMethod({payment: payment({state})});

          const settled = cy('payment-settled');
          expect(settled).not.toBeNull();
          expect(settled!.textContent).toContain('arrival.payment.alreadySettled');
          expect(getByTestId('finish-actions')).toBeTruthy();
          expect(cy('next-button')).toBeNull();
          expect(cy('payment-method-0')).toBeNull();
        });
      });

      describe('a running terminal payment', () => {
        it('shows the instruction and cancels on request', () => {
          const {getByText, cancelCardPayment} = renderPaymentMethod({step: Step.CONFIRMED, method: 'card'});

          expect(getByText('arrival.payment.cardInstruction')).toBeTruthy();
          const cancel = cy('payment-cancel') as HTMLButtonElement;
          expect(cancel).not.toBeNull();
          expect(cancel.disabled).toBe(false);
          fireEvent.click(cancel);

          expect(cancelCardPayment).toHaveBeenCalledTimes(1);
          expect(cy('next-button')).toBeNull();
        });

        it('says that the cancellation failed and lets the user cancel again', () => {
          const {cancelCardPayment} = renderPaymentMethod({
            step: Step.CONFIRMED, method: 'card', notice: 'cancelFailed', cardPaymentId: '-Nabc123_XYZ-def4568',
          });

          const notice = cy('payment-notice');
          expect(notice).not.toBeNull();
          expect(notice!.getAttribute('data-notice')).toBe('cancelFailed');
          expect(notice!.textContent).toBe('arrival.payment.cancelFailed');
          fireEvent.click(cy('payment-cancel') as HTMLButtonElement);
          expect(cancelCardPayment).toHaveBeenCalledTimes(1);
        });

        it('shows no notice while the terminal payment runs normally', () => {
          renderPaymentMethod({step: Step.CONFIRMED, method: 'card'});
          expect(cy('payment-notice')).toBeNull();
        });

        it('disables Cancel while the cancellation is being sent', () => {
          const {cancelCardPayment} = renderPaymentMethod({
            step: Step.CONFIRMED, method: 'card', cardPaymentId: '-Nabc123_XYZ-def4568', submitting: true,
          });

          const cancel = cy('payment-cancel') as HTMLButtonElement;
          expect(cancel.disabled).toBe(true);
          fireEvent.click(cancel);
          expect(cancelCardPayment).not.toHaveBeenCalled();
        });

        it('does not cancel while the choice is being sent', () => {
          const {cancelCardPayment} = renderPaymentMethod({step: Step.CONFIRMED, method: 'card', submitting: true});

          const cancel = cy('payment-cancel') as HTMLButtonElement;
          expect(cancel.disabled).toBe(true);
          fireEvent.click(cancel);
          expect(cancelCardPayment).not.toHaveBeenCalled();
        });
      });

      describe('a checkout', () => {
        it('says that it goes to the checkout', () => {
          const {getByText} = renderPaymentMethod({step: Step.CONFIRMED, method: 'checkout'});

          expect(getByText('arrival.payment.redirect')).toBeTruthy();
          expect(cy('payment-cancel')).toBeNull();
          expect(cy('next-button')).toBeNull();
        });
      });

      describe('the notices', () => {
        it.each(['failure', 'noAnswer', 'cancelFailed', 'chooseFailed', 'locked', 'unknown', 'unknownChoice', 'feeNotComputable'])(
          'shows the notice %s above the options', notice => {
            renderPaymentMethod({notice});

            const shown = cy('payment-notice');
            expect(shown).not.toBeNull();
            expect(shown!.getAttribute('data-notice')).toBe(notice);
            expect(shown!.textContent).toBe(`arrival.payment.${notice}`);
            expect(cy('payment-method-0')).not.toBeNull();
          });

        it('shows no notice without one', () => {
          renderPaymentMethod();
          expect(cy('payment-notice')).toBeNull();
        });
      });
    });
  });
});
