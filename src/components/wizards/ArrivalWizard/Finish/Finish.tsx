import PropTypes from 'prop-types';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch } from 'react-redux';
import styled from 'styled-components';
import {getFromItemKey} from '../../../../util/reference-number';
import Wrapper from './Wrapper';
import Heading from './Heading';
import {ReferenceNumberMessage} from './Message';
import FinishActions from './FinishActions'
import PaymentMethodImport from '../../../../containers/PaymentMethodContainer'
const PaymentMethod = PaymentMethodImport as any
import {HeadingType} from '../../MovementWizard'
import Fees from './Fees'
import FinishLoading from './FinishLoading'
import Button from '../../../Button'
import formatMoney from '../../../../util/formatMoney'
import {loadPayment} from '../../../../modules/ui/arrivalPayment'

const InfoCard = styled.div`
  background-color: #fafafa;
  border: 1px solid #eee;
  border-radius: 6px;
  padding: 1em;
  width: 100%;
  max-width: 500px;
`;

const FullWidth = styled.div`
  width: 100%;
`;

const AmountDue = styled.div`
  font-size: 1.2em;
  margin-top: 0.5em;
`;

const LoadFailedMessage = styled.div`
  font-size: 1.2em;
  margin: 1em;
  color: ${props => props.theme.colors.danger};
`;

const RetryWrapper = styled.div`
  text-align: center;
  margin-bottom: 1em;
`;

// The end of the arrival wizard, and the payment page of an arrival: the
// landing fee as the server answers it (GET .../payment, in `payment`,
// loaded by the container), and the choice of how to pay it when one is due.
// The server's amount is the one paid: the wizard's fee breakdown is shown
// only when it agrees with it.
const Finish = props => {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const {
    isUpdate,
    headingType,
    itemKey,
    fees,
    payment,
    createMovementFromMovement,
    finish
  } = props
  const heading = headingType === HeadingType.UPDATED
    ? t('arrival.updated')
    : headingType === HeadingType.CREATED
      ? t('arrival.created')
      : undefined;

  const finishActions = (
    <FullWidth>
      <FinishActions itemKey={itemKey} createMovementFromMovement={createMovementFromMovement} finish={finish}/>
    </FullWidth>
  );

  if (isUpdate) {
    return (
      <Wrapper>
        {heading && <Heading>{heading}</Heading>}
        {finishActions}
      </Wrapper>
    );
  }

  const forThis = !!payment && payment.status !== 'idle' && payment.key === itemKey;
  if (!forThis || payment.status === 'loading') {
    return <FinishLoading/>;
  }

  if (payment.status === 'failed') {
    return (
      <Wrapper>
        {heading && <Heading>{heading}</Heading>}
        <LoadFailedMessage data-cy="payment-load-failed">{t('arrival.payment.loadFailed')}</LoadFailedMessage>
        <RetryWrapper>
          <Button
            type="button"
            label={t('arrival.payment.retry')}
            icon="refresh"
            onClick={() => dispatch(loadPayment(itemKey))}
            dataCy="payment-retry"
          />
        </RetryWrapper>
        {finishActions}
      </Wrapper>
    );
  }

  const showPayment = payment.status === 'loaded' && payment.due === true;
  if (!showPayment) {
    // Unavailable: the server refused the payment of this arrival to the
    // caller (not found, not theirs, or a choice refused as such).
    return (
      <Wrapper>
        {heading && <Heading>{heading}</Heading>}
        {payment.status === 'unavailable' && (
          <LoadFailedMessage data-cy="payment-unavailable">{t('arrival.payment.unavailable')}</LoadFailedMessage>
        )}
        {finishActions}
      </Wrapper>
    );
  }

  const feesAgree = !!fees && typeof fees.totalGross === 'number' && fees.totalGross === payment.amount;

  return (
    <Wrapper>
      {heading && <Heading>{heading}</Heading>}
      <InfoCard>
        <ReferenceNumberMessage>{t('arrival.referenceNumber', {number: getFromItemKey(itemKey)})}</ReferenceNumberMessage>
        {feesAgree ? (
          <Fees fees={fees}/>
        ) : typeof payment.amount === 'number' ? (
          <AmountDue data-cy="payment-amount">
            {t('arrival.payment.amountDue', {amount: formatMoney(payment.amount)})}
          </AmountDue>
        ) : null}
      </InfoCard>
      <FullWidth>
        <PaymentMethod
          itemKey={itemKey}
          createMovementFromMovement={createMovementFromMovement}
          finish={finish}
        />
      </FullWidth>
    </Wrapper>
  );
};

const feesShape = PropTypes.shape({
  landings: PropTypes.number.isRequired,
  landingFeeSingle: PropTypes.number,
  landingFeeCode: PropTypes.string,
  landingFeeTotal: PropTypes.number,
  goArounds: PropTypes.number,
  goAroundFeeSingle: PropTypes.number,
  goAroundFeeCode: PropTypes.string,
  goAroundFeeTotal: PropTypes.number,
  totalNet: PropTypes.number,
  vat: PropTypes.number,
  roundingDifference: PropTypes.number,
  totalGross: PropTypes.number
})

const paymentShape = PropTypes.shape({
  status: PropTypes.oneOf(['idle', 'loading', 'failed', 'unavailable', 'loaded']).isRequired,
  key: PropTypes.string,
  due: PropTypes.bool,
  amount: PropTypes.number,
  currency: PropTypes.string,
  options: PropTypes.arrayOf(PropTypes.shape({
    method: PropTypes.string.isRequired,
    paymentMethodTypes: PropTypes.arrayOf(PropTypes.string),
    invoiceRecipientName: PropTypes.string,
  })),
  state: PropTypes.string,
})

Finish.propTypes = {
  finish: PropTypes.func.isRequired,
  createMovementFromMovement: PropTypes.func.isRequired,
  isUpdate: PropTypes.bool,
  headingType: PropTypes.oneOf(Object.values(HeadingType)).isRequired,
  itemKey: PropTypes.string.isRequired,
  fees: feesShape.isRequired,
  payment: paymentShape.isRequired,
};

export default Finish;
