import {connect} from 'react-redux';
import CentralSignInConfirmation from '../components/CentralSignInConfirmation';
import {confirmCentralSignIn, declineCentralSignIn} from '../modules/auth/actions';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => ({
  email: state.auth.centralSignInConfirmation ? state.auth.centralSignInConfirmation.email : '',
});

const mapActionCreators = {
  confirm: confirmCentralSignIn,
  decline: declineCentralSignIn,
};

export default connect(mapStateToProps, mapActionCreators)(CentralSignInConfirmation);
