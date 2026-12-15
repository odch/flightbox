import React from 'react';
import styled from 'styled-components';
import { Trans, useTranslation } from 'react-i18next';
import EntranceLayout from '../EntranceLayout';
import H1 from '../H1';
import Button from '../Button';

const Text = styled.p`
  line-height: 1.4;
  overflow-wrap: anywhere;
`;

const Hint = styled.p`
  font-size: 0.9em;
  color: #666;
  line-height: 1.4;
`;

const Buttons = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 1em;
  margin-top: 2em;

  @media (max-width: 600px) {
    flex-direction: column;
  }
`;

interface Props {
  email: string;
  confirm: () => void;
  decline: () => void;
}

// The pilot app's sign-in token is for an account this browser did not last
// sign in with (util/centralSignIn): the visitor continues as its address
// or goes to the login page.
const CentralSignInConfirmation = ({ email, confirm, decline }: Props) => {
  const { t } = useTranslation();
  return (
    <EntranceLayout>
      <H1>{t('login.centralConfirmTitle')}</H1>
      <Text data-cy="central-sign-in-email">
        <Trans i18nKey="login.centralConfirmText" values={{ email }} components={{ bold: <strong/> }}/>
      </Text>
      <Hint>{t('login.centralConfirmHint')}</Hint>
      <Buttons>
        <Button label={t('login.centralConfirmButton')} icon="check" primary onClick={confirm} dataCy="central-sign-in-confirm"/>
        <Button label={t('login.cancelButton')} onClick={decline} dataCy="central-sign-in-decline"/>
      </Buttons>
    </EntranceLayout>
  );
};

export default CentralSignInConfirmation;
