import {connect} from 'react-redux';
import {requestCentralSignIn} from '../modules/auth';
import CentralLoginForm from '../components/LoginPage/CentralLoginForm';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => ({
  failure: state.auth.centralSignInFailure === true,
});

const mapActionCreators = {
  signIn: requestCentralSignIn,
};

export default connect(mapStateToProps, mapActionCreators)(CentralLoginForm);
