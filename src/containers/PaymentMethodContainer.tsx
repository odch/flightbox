import {connect} from 'react-redux';
import PaymentMethod from '../components/wizards/ArrivalWizard/Finish/PaymentMethod';
import {
  cancelCardPayment, choosePayment, loadPayment, selectOption, setMethod, setStep
} from '../modules/ui/arrivalPayment';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => ({
  payment: state.ui.arrivalPayment.payment,
  selected: state.ui.arrivalPayment.selected,
  method: state.ui.arrivalPayment.method,
  step: state.ui.arrivalPayment.step,
  notice: state.ui.arrivalPayment.notice,
  submitting: state.ui.arrivalPayment.submitting,
  autoChosenFor: state.ui.arrivalPayment.autoChosenFor,
});

const mapActionCreators = {
  selectOption,
  choosePayment,
  cancelCardPayment,
  setMethod,
  setStep,
  loadPayment,
};

export default connect(mapStateToProps, mapActionCreators)(PaymentMethod as any);
