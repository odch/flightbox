import React, { useEffect } from 'react';
import {connect} from 'react-redux';
import {createMovementFromMovement} from '../modules/ui/movements';
import {saveMovement} from '../modules/movements';
import {loadPayment, reset as resetPayment} from '../modules/ui/arrivalPayment';
import Finish from '../components/wizards/ArrivalWizard/Finish';
import {HeadingType} from '../components/wizards/MovementWizard';
import {RootState} from '../modules';
import {PaymentInfo} from '../modules/ui/arrivalPayment/reducer';

interface Fees {
  landings: number;
  landingFeeSingle?: number;
  landingFeeCode?: string;
  landingFeeTotal?: number;
  goArounds: number;
  goAroundFeeSingle?: number;
  goAroundFeeCode?: string;
  goAroundFeeTotal?: number;
  totalNet?: number;
  vat?: number;
  roundingDifference?: number;
  totalGross?: number;
}

interface Props {
  createMovementFromMovement: (key: string, type: string) => void;
  loadPayment: (key: string) => void;
  resetPayment: () => void;
  finish: () => void;
  isUpdate?: boolean;
  headingType: string;
  itemKey: string;
  fees: Fees;
  payment: PaymentInfo;
  saveMovement: () => void;
}

// The end of the arrival wizard and the payment page of an arrival: loads
// how the landing fee of the arrival may be paid from the API (the server
// decides whether a fee is due, the amount and the options) and forgets it
// when the page goes, which also stops a running card payment's polling.
const ArrivalFinishContainer = (props: Props) => {
  useEffect(() => {
    if (!props.isUpdate && props.itemKey) {
      props.loadPayment(props.itemKey);
    }
    return () => {
      props.resetPayment();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const {
    fees,
    payment,
    createMovementFromMovement,
    finish,
    isUpdate,
    headingType,
    itemKey,
  } = props;

  const FinishAny = Finish as any;
  return (
    <FinishAny
      createMovementFromMovement={createMovementFromMovement}
      finish={finish}
      isUpdate={isUpdate}
      headingType={headingType}
      itemKey={itemKey}
      fees={fees}
      payment={payment}
    />
  );
};

const feesOf = (wizardValues: any): Fees => ({
  landings: wizardValues.landingCount,
  landingFeeSingle: wizardValues.landingFeeSingle,
  landingFeeCode: wizardValues.landingFeeCode,
  landingFeeTotal: wizardValues.landingFeeTotal,
  goArounds: wizardValues.goAroundCount,
  goAroundFeeSingle: wizardValues.goAroundFeeSingle,
  goAroundFeeCode: wizardValues.goAroundFeeCode,
  goAroundFeeTotal: wizardValues.goAroundFeeTotal,
  totalNet: wizardValues.feeTotalNet,
  vat: wizardValues.feeVat,
  roundingDifference: wizardValues.feeRoundingDifference,
  totalGross: wizardValues.feeTotalGross,
});

const mapStateToProps = (state: RootState, ownProps: any) => {
  const wizardValues = (state.ui.wizard as any).values || {};
  return Object.assign({}, ownProps, {
    finish: ownProps.finish,
    isUpdate: ownProps.isUpdate,
    headingType: ownProps.headingType || HeadingType.NONE,
    // Named by the payment page, whose wizard may have no arrival loaded
    itemKey: ownProps.itemKey || wizardValues.key || (state.ui.wizard as any).itemKey,
    // The wizard's fee breakdown
    fees: feesOf(wizardValues),
    payment: state.ui.arrivalPayment.payment,
  });
};

const mapActionCreators = {
  createMovementFromMovement,
  loadPayment,
  resetPayment,
  saveMovement,
};

export default connect(mapStateToProps, mapActionCreators)(ArrivalFinishContainer);
