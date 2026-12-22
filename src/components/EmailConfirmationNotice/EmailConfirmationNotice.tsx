import React from 'react';
import styled from 'styled-components';
import { useTranslation } from 'react-i18next';
import Button from '../Button';
import MaterialIcon from '../MaterialIcon';

const Wrapper = styled.div`
  margin: 1em auto;
  max-width: 800px;
  padding: 0.75em 1em;
  border-radius: 10px;
  border-left: 4px solid #b26a00;
  background-color: ${props => props.theme.colors.background};
  line-height: 1.4;
`;

const Text = styled.p`
  margin: 0 0 0.75em;
`;

interface EmailConfirmationNoticeProps {
  show: boolean;
  confirmEmailWithCode: () => void;
}

/**
 * Where logins are personal only a verified address owns movements: a
 * pilot whose address was never verified sees an empty list and cannot
 * save a movement. Says so, and confirms the address with a code sent to
 * it (signs out first).
 */
const EmailConfirmationNotice = ({ show, confirmEmailWithCode }: EmailConfirmationNoticeProps) => {
  const { t } = useTranslation();
  if (!show) {
    return null;
  }
  return (
    <Wrapper data-cy="email-confirmation-notice" role="alert">
      <Text><MaterialIcon icon="warning"/> {t('emailConfirmation.text')}</Text>
      <Button
        type="button"
        label={t('emailConfirmation.button')}
        icon="send"
        primary
        onClick={confirmEmailWithCode}
        dataCy="email-confirmation-button"
      />
    </Wrapper>
  );
};

export default EmailConfirmationNotice;
