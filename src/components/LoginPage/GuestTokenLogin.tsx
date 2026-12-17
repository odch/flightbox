import React from 'react';
import Button from '../Button'
import styled from 'styled-components'
import Failure from './Failure'
import { useTranslation } from 'react-i18next';

// Below the divider of the sign-in (secondary): the divider spaces it.
const StyledButton = styled(Button)<{ $secondary?: boolean }>`
  margin-top: ${props => (props.$secondary ? '1.5em' : '2em')};
  margin-bottom: ${props => (props.$secondary ? '0' : '1em')};
  width: 100%;
`

// `label`: e.g. «Als Gast fortfahren» on the login of a PPR request;
// `secondary`: beside the sign-in, which is the primary button then
const GuestTokenLogin = ({submitting, failure, queryToken, authenticate, label, secondary = false}) => {
  const { t } = useTranslation();
  const handleClick = () => {
    authenticate(queryToken)
  }

  return (
    <>
      <StyledButton
        type="button"
        label={label || t('login.loginAsGuest')}
        icon={secondary ? 'person_outline' : 'send'}
        disabled={submitting}
        primary={!secondary}
        $secondary={secondary}
        loading={submitting}
        onClick={handleClick}
      />
      {failure && <Failure failure={failure}/>}
    </>
  )
}

export default GuestTokenLogin
