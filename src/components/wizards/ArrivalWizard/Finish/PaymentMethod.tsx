import React, {useEffect, useState} from 'react'
import PropTypes from 'prop-types'
import {useTranslation} from 'react-i18next'
import styled from 'styled-components'
import {Step} from '../../../../modules/ui/arrivalPayment'
import SingleSelect from '../../../SingleSelect'
import {CancelButton, NextButton} from '../../../WizardNavigation'
import CashPaymentMessage from './CashPaymentMessage'
import FinishActions from './FinishActions'
import TwintPaymentMessage from './TwintPaymentMessage'
import {useLocation} from 'react-router-dom'
import CardExternalPaymentMessage from './CardExternalPaymentMessage'
import Heading from './Heading'
import Centered from '../../../Centered'
import MaterialIcon from '../../../MaterialIcon'

const Container = styled.div`
`

const SelectContainer = styled.div`
  width: 400px;
  max-width: 100%;
  margin: auto;
  font-size: 1.5em;
`

const InstructionMessage = styled.div`
  font-size: 1.2em;
  margin: 1em;
`

const FailureMessage = styled(InstructionMessage)`
  color: ${props => props.theme.colors.danger};
`

const StyledNextButton = styled(NextButton)`
  margin-top: 1em;
  margin-bottom: 1em;
`

const StyledCancelButton = styled(CancelButton)`
  margin-top: 1em;
  margin-bottom: 1em;
`

// The notices of the options step (locale keys arrival.payment.<notice>).
const NOTICES = ['failure', 'noAnswer', 'cancelFailed', 'chooseFailed', 'locked', 'unknown', 'unknownChoice', 'feeNotComputable'];

// An online payment limited to one payment method is named after it, where
// the locales have a name for it (arrival.payment.checkoutTypes.<type>).
const checkoutLabelKeys = ({paymentMethodTypes: types}: { paymentMethodTypes?: string[] }) => [
  ...(types && types.length === 1 ? [`arrival.payment.checkoutTypes.${types[0]}`] : []),
  'arrival.payment.checkoutCta',
];

// The landing fee payment of an arrival: the options the server offers
// (GET .../payment, in `payment`), the choice (POST, through the
// arrivalPayment sagas) and, for a terminal payment, the wait for the
// terminal with a cancel. Selection by the index of the option in
// payment.options.
const PaymentMethod = (props: any) => {
  const {t} = useTranslation();
  const location = useLocation();
  const [initialized, setInitialized] = useState(false);

  const {
    itemKey,
    payment,
    selected,
    method,
    step,
    notice,
    submitting,
    autoChosenFor,
    createMovementFromMovement,
    finish,
    selectOption,
    choosePayment,
    cancelCardPayment,
  } = props;

  const options = payment && Array.isArray(payment.options) ? payment.options : [];
  // Back from an online checkout the pilot cancelled: the payment service
  // sends them here with ?cancel=true.
  const checkoutCancelled = new URLSearchParams(location.search).get('cancel') === 'true';
  const isOpen = payment && (payment.state === 'open' || payment.state === 'pending');

  useEffect(() => {
    // Back from the online checkout: its success page says so. The
    // arrival's state comes from the server on the next visit (the payment
    // service and the trigger complete it).
    const query = new URLSearchParams(location.search);
    if (query.get('success') === 'true') {
      props.setMethod('checkout');
      props.setStep(Step.COMPLETED);
      setInitialized(true);
      return;
    }

    // Only one way to pay: chosen at once, as the server offers it, once
    // per arrival. A reload after a refusal or a choice without answer
    // shows the page again but never sends a second choice, nor does the
    // return from a cancelled checkout (it would go straight back to it).
    if (options.length === 1 && isOpen && autoChosenFor !== itemKey && !checkoutCancelled) {
      choosePayment(itemKey, options[0]);
    }

    setInitialized(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!initialized) {
    return <Centered><MaterialIcon icon="sync" rotate="left"/> {t('common.loading')}</Centered>;
  }

  const finishActions = (
    <FinishActions itemKey={itemKey}
                   createMovementFromMovement={createMovementFromMovement}
                   finish={finish}/>
  );

  if (step === Step.COMPLETED) {
    return (
      <Container data-cy="payment-completed" data-method={method}>
        {method === 'cash' ? (
          <CashPaymentMessage itemKey={itemKey}/>
        ) : method === 'twint_external' ? (
          <TwintPaymentMessage {...{itemKey} as any}/>
        ) : method === 'card_external' ? (
          <CardExternalPaymentMessage {...{itemKey} as any}/>
        ) : method === 'checkout' || method === 'card' ? (
          <Heading>{t('arrival.payment.success')}</Heading>
        ) : null}
        {finishActions}
      </Container>
    );
  }

  if (step === Step.OPTIONS && !isOpen) {
    return (
      <Container>
        <InstructionMessage data-cy="payment-settled">{t('arrival.payment.alreadySettled')}</InstructionMessage>
        {finishActions}
      </Container>
    );
  }

  if (step === Step.CONFIRMED && method === 'card') {
    return (
      <Container>
        {notice === 'cancelFailed' && (
          <FailureMessage data-cy="payment-notice" data-notice={notice}>{t('arrival.payment.cancelFailed')}</FailureMessage>
        )}
        <InstructionMessage>{t('arrival.payment.cardInstruction')}</InstructionMessage>
        <StyledCancelButton
          type="button"
          label={t('arrival.payment.cancel')}
          onClick={() => {
            if (!submitting) {
              cancelCardPayment();
            }
          }}
          disabled={!!submitting}
          dataCy="payment-cancel"
        />
      </Container>
    );
  }

  if (step === Step.CONFIRMED && method === 'checkout') {
    return (
      <Container>
        <InstructionMessage>{t('arrival.payment.redirect')}</InstructionMessage>
      </Container>
    );
  }

  // Due, but no way to pay it here (e.g. the server cannot compute the fee
  // and the caller has only card or online payments).
  if (options.length === 0) {
    return (
      <Container>
        <FailureMessage data-cy="payment-unavailable">{t('arrival.payment.unavailable')}</FailureMessage>
        {finishActions}
      </Container>
    );
  }

  const items = options.map((option: any, index: number) => ({
    value: String(index),
    label: option.method === 'checkout'
      ? t(checkoutLabelKeys(option))
      : option.method === 'invoice'
        ? t('arrival.payment.invoice', {recipient: option.invoiceRecipientName})
        : t(`paymentMethods.${option.method}`),
  }));

  // A single option is the selection without a click; selecting it would
  // clear the notice of the last choice.
  const current = selected === null || selected === undefined
    ? (options.length === 1 ? '0' : null)
    : selected;
  const selectedOption = current === null ? undefined : options[Number(current)];
  const canChoose = !!selectedOption && !submitting;

  return (
    <Container>
      {NOTICES.includes(notice) ? (
        <FailureMessage data-cy="payment-notice" data-notice={notice}>{t(`arrival.payment.${notice}`)}</FailureMessage>
      ) : checkoutCancelled ? (
        <FailureMessage data-cy="payment-notice" data-notice="checkoutCancelled">
          {t('arrival.payment.checkoutCancelled')}
        </FailureMessage>
      ) : null}
      <InstructionMessage>{t('arrival.payment.selectMethod')}</InstructionMessage>
      <SelectContainer>
        <SingleSelect
          items={items}
          orientation="vertical"
          onChange={e => selectOption(e.target.value)}
          value={current === null ? undefined : current}
          dataCy="payment-method"
        />
      </SelectContainer>
      <StyledNextButton
        type="submit"
        label={t('arrival.payment.next')}
        icon="navigate_next"
        onClick={() => {
          if (canChoose) {
            choosePayment(itemKey, selectedOption);
          }
        }}
        dataCy="next-button"
        primary
        disabled={!canChoose}
      />
    </Container>
  );
};

(PaymentMethod as any).propTypes = {
  itemKey: PropTypes.string.isRequired,
  payment: PropTypes.shape({
    options: PropTypes.arrayOf(PropTypes.shape({
      method: PropTypes.string.isRequired,
      paymentMethodTypes: PropTypes.arrayOf(PropTypes.string),
      invoiceRecipientName: PropTypes.string,
    })),
    state: PropTypes.string,
  }).isRequired,
  selected: PropTypes.string,
  method: PropTypes.string,
  step: PropTypes.string.isRequired,
  notice: PropTypes.string,
  submitting: PropTypes.bool,
  autoChosenFor: PropTypes.string,
  createMovementFromMovement: PropTypes.func.isRequired,
  finish: PropTypes.func.isRequired,
  selectOption: PropTypes.func.isRequired,
  choosePayment: PropTypes.func.isRequired,
  cancelCardPayment: PropTypes.func.isRequired,
  setMethod: PropTypes.func.isRequired,
  setStep: PropTypes.func.isRequired,
};

export default PaymentMethod;
