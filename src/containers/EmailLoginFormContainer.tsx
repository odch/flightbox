import {connect} from 'react-redux';
import {updateEmail, resetOtp} from '../modules/ui/loginPage';
import {sendAuthenticationEmail, verifyOtpCode, loginWithPasskey} from '../modules/auth';
import {hideLogin} from '../modules/ui/showLogin';
import EmailLoginForm from '../components/LoginPage/EmailLoginForm';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => {
  const {email, emailSent} = state.ui.loginPage;
  const showCancel = state.ui.showLogin === true;

  let submitting = false;
  let failure = false;
  let tooManyRequests = false;
  let retryAfterSeconds: number | undefined;
  let otpVerificationFailure = false;
  let passkeyLoginSubmitting = false;
  let passkeyLoginFailure = false;
  let passkeyLoginEmailNotVerified = false;

  if (state.auth) {
    submitting = state.auth.submitting || false;
    failure = state.auth.failure || false;
    tooManyRequests = state.auth.emailRateLimited || false;
    retryAfterSeconds = state.auth.emailRetryAfterSeconds;
    otpVerificationFailure = state.auth.otpVerificationFailure || false;
    passkeyLoginSubmitting = (state.auth.passkeyLogin && state.auth.passkeyLogin.submitting) || false;
    passkeyLoginFailure = (state.auth.passkeyLogin && state.auth.passkeyLogin.failure) || false;
    passkeyLoginEmailNotVerified = (state.auth.passkeyLogin && state.auth.passkeyLogin.emailNotVerified) || false;
  }

  return {
    email,
    submitting,
    failure,
    tooManyRequests,
    retryAfterSeconds,
    emailSent,
    showCancel,
    otpVerificationFailure,
    passkeysEnabled: __CONF__.passkeysEnabled === true,
    passkeyLoginSubmitting,
    passkeyLoginFailure,
    passkeyLoginEmailNotVerified,
  };
};

const mapActionCreators = {
  updateEmail,
  resetOtp,
  sendAuthenticationEmail,
  verifyOtpCode,
  loginWithPasskey,
  onCancel: hideLogin,
};

export default connect(mapStateToProps, mapActionCreators)(EmailLoginForm);
