import React from 'react';
import styled from 'styled-components';
import { useTranslation } from 'react-i18next';
import Button from '../Button';
import Failure from './Failure';
import GuestTokenLogin from '../../containers/GuestTokenLoginContainer';

// The login where the central login is the only one (centralLoginOnly,
// util/centralSignIn): the button leads to the login, where pilots sign in
// with their Flightbox account (passkey or e-mail code) and come back
// signed in. The guest session of a link with the guest access token stays.

const Text = styled.p`
  line-height: 1.4;
  margin: 0 0 1.5em;
`;

const SignInButton = styled(Button)`
  width: 100%;
`;

const Hint = styled.div`
  font-size: 0.85em;
  line-height: 1.4;
  color: #777;
  margin-top: 0.8em;
`;

const OrContainer = styled.div`
  text-align: center;
  border-top: 1px solid #ddd;
  margin-top: 2.5em;
`;

const OrText = styled.span`
  position: relative;
  top: -10px;
  background-color: white;
  padding: 0 20px;
`;

interface Props {
  queryToken?: string | null;
  guestOnly?: boolean;
  // The login of a PPR request: the page above says what it is for.
  ppr?: boolean;
  failure: boolean;
  signIn: () => void;
}

const CentralLoginForm = ({ queryToken, guestOnly, ppr, failure, signIn }: Props) => {
  const { t } = useTranslation();
  const guestLabel = t('login.continueAsGuest');

  if (guestOnly) {
    return queryToken ? <GuestTokenLogin queryToken={queryToken} label={guestLabel}/> : null;
  }

  return (
    <div data-cy="central-login">
      {!ppr && <Text>{t('login.centralText')}</Text>}
      {failure && <Failure failure={true}/>}
      <SignInButton
        type="button"
        label={t('login.loginButton')}
        icon="send"
        primary
        onClick={signIn}
        dataCy="central-sign-in"
      />
      <Hint>{t(ppr ? 'ppr.login.emailHint' : 'login.centralHint')}</Hint>
      {queryToken && (
        <>
          <OrContainer><OrText>{t('login.or')}</OrText></OrContainer>
          <GuestTokenLogin queryToken={queryToken} label={guestLabel} secondary/>
          <Hint>{t(ppr ? 'ppr.login.guestHint' : 'login.centralGuestHint')}</Hint>
        </>
      )}
    </div>
  );
};

export default CentralLoginForm;
