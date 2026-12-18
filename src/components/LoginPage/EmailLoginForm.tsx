import PropTypes from 'prop-types';
import React from 'react';
import styled from 'styled-components';
import { useTranslation } from 'react-i18next';
import LabeledComponent from '../LabeledComponent';
import Failure from './Failure';
import Button from '../Button';
import GuestTokenLogin from '../../containers/GuestTokenLoginContainer'
import OtpCodeForm from './OtpCodeForm';
import PasskeyLoginButton from './PasskeyLoginButton';
import {rateLimitMessage} from '../../util/rateLimitMessage';
import { isPasskeySupported } from '../../util/webauthn';

const handleSubmit = (authenticate, email, local, e) => {
  e.preventDefault();
  authenticate(email, local);
};

const StyledLabeledComponent = styled(LabeledComponent)`
  margin-bottom: 2em;
`;

const StyledInput = styled.input`
  border: 0;
  border-bottom: 1px solid #000;
  padding: 1px;
`;

const LoginDialogButton = styled(Button)`
  @media (max-width: 600px) {
    width: 100%;
  }
`;

const SubmitButton = styled(LoginDialogButton)`
  float: right;
  margin-bottom: 1em;
`;

// Holds the floating login button in its height. Unlike overflow: hidden,
// this does not cut off the shadow of the button, which stands at its edge.
const StyledForm = styled.form<{ disabled?: boolean }>`
  display: flow-root;
`

const StyledHint = styled.div`
  font-size: 0.8em;
  color: #aaa;
`

const StyledOrContainer = styled.div`
  text-align: center;
  border-top: 1px solid #ddd;
  margin-top: 3em;
`

const StyledOrText = styled.span`
  position: relative;
  top: -8px;
  background-color: white;
  padding: 20px;
`

const EmailLoginForm = props => {
  const { t } = useTranslation();
  const {
    queryToken,
    guestOnly,
    // The login for a PPR request: what each way offers for it
    ppr,
    sendAuthenticationEmail,
    verifyOtpCode,
    email,
    submitting,
    failure,
    tooManyRequests,
    retryAfterSeconds,
    emailSent,
    otpVerificationFailure,
    updateEmail,
    resetOtp,
    passkeysEnabled,
    loginWithPasskey,
    passkeyLoginSubmitting,
    passkeyLoginFailure,
    passkeyLoginEmailNotVerified,
  } = props;

  if (emailSent) {
    return (
      <OtpCodeForm
        email={email}
        submitting={submitting}
        failure={otpVerificationFailure}
        tooManyRequests={tooManyRequests}
        retryAfterSeconds={retryAfterSeconds}
        onSubmit={(code) => verifyOtpCode(email, code)}
        onResend={() => sendAuthenticationEmail(email, !!queryToken)}
        onChangeEmail={resetOtp}
      />
    );
  }

  const emailInput = (
    <StyledInput
      type="email"
      value={email}
      autoFocus={true}
      readOnly={submitting}
      onChange={e => {
        updateEmail(e.target.value);
      }}
      data-cy="email"
    />
  );

  return (
    <div>
      {!guestOnly && (
        <StyledForm
          onSubmit={handleSubmit.bind(null, sendAuthenticationEmail, email, !!queryToken)}
          disabled={props.submitting}
          data-cy="login-form"
        >
          <StyledLabeledComponent label={t('login.emailLabel')} component={emailInput}/>
          {failure && (() => {
            const rl = tooManyRequests ? rateLimitMessage(retryAfterSeconds) : undefined;
            return <Failure failure={failure} messageKey={rl && rl.key} messageValues={rl && rl.values}/>;
          })()}
          <SubmitButton
            type="submit"
            label={t('login.loginButton')}
            icon="send"
            disabled={submitting || email.length === 0}
            primary
            dataCy="submit"
            loading={props.submitting}
          />
          {props.showCancel === true && (
            <LoginDialogButton type="button" label={t('login.cancelButton')} onClick={props.onCancel} dataCy="cancel"/>
          )}
        </StyledForm>
      )}
      {!guestOnly && (ppr || queryToken) && (
        <StyledHint>{t(ppr ? 'ppr.login.emailHint' : 'login.hintEmailLogin')}</StyledHint>
      )}
      {!guestOnly && passkeysEnabled && isPasskeySupported() && (
        <>
          <StyledOrContainer><StyledOrText>{t('login.or')}</StyledOrText></StyledOrContainer>
          <PasskeyLoginButton
            email={email}
            submitting={!!passkeyLoginSubmitting}
            failure={!!passkeyLoginFailure}
            emailNotVerified={!!passkeyLoginEmailNotVerified}
            loginWithPasskey={loginWithPasskey}
          />
        </>
      )}
      {queryToken && (
        guestOnly
          ? <GuestTokenLogin queryToken={queryToken} label={ppr ? t('ppr.login.continueAsGuest') : undefined}/>
          : (
            <>
              <StyledOrContainer><StyledOrText>{t('login.or')}</StyledOrText></StyledOrContainer>
              <GuestTokenLogin queryToken={queryToken} label={ppr ? t('ppr.login.continueAsGuest') : undefined}/>
              <StyledHint>{t(ppr ? 'ppr.login.guestHint' : 'login.hintGuestLogin')}</StyledHint>
            </>
          )
      )}
    </div>
  )
};

(EmailLoginForm as any).propTypes = {
  queryToken: PropTypes.string,
  guestOnly: PropTypes.bool,
  ppr: PropTypes.bool,
  sendAuthenticationEmail: PropTypes.func.isRequired,
  verifyOtpCode: PropTypes.func.isRequired,
  updateEmail: PropTypes.func.isRequired,
  resetOtp: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  showCancel: PropTypes.bool.isRequired,
  email: PropTypes.string.isRequired,
  submitting: PropTypes.bool.isRequired,
  failure: PropTypes.bool.isRequired,
  emailSent: PropTypes.bool.isRequired,
  otpVerificationFailure: PropTypes.bool.isRequired,
  passkeysEnabled: PropTypes.bool,
  loginWithPasskey: PropTypes.func,
  passkeyLoginSubmitting: PropTypes.bool,
  passkeyLoginFailure: PropTypes.bool,
  passkeyLoginEmailNotVerified: PropTypes.bool,
};

export default EmailLoginForm;
