import PropTypes from 'prop-types';
import React, {useEffect, useState} from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import ItemList from '../ItemList';
import {isSendableEmail, normalizeEmail} from '../../util/emails';
import {ReadAccessState} from '../../modules/settings/readAccess/reducer';

const ErrorText = styled.p`
  color: ${props => props.theme.colors.danger};
  margin: 0 0 1em 0;
`;

const MutedText = styled.p`
  color: #666;
`;

type InputError = 'invalidEmail' | 'duplicateEmail';

// The message of a change the server refused
const CHANGE_FAILURE_MESSAGES = {
  'too-many-entries': 'adminReadAccess.tooManyEntries',
  'invalid': 'adminReadAccess.invalidEmail',
  'failed': 'adminReadAccess.saveFailed',
} as const;

interface Props {
  readAccess: ReadAccessState;
  loadReadAccess: () => void;
  grantReadAccess: (email: string) => void;
  revokeReadAccess: (email: string) => void;
}

// The logins with read access, by the address they sign in with. The list
// is loaded each time the tab opens; each change answers the list as stored.
const ReadAccessEmailList = (props: Props) => {
  const {t} = useTranslation();
  const {readAccess, loadReadAccess, grantReadAccess, revokeReadAccess} = props;
  const {emails, loaded, loadFailed, pending, changeFailure} = readAccess;

  const [newEmail, setNewEmail] = useState('');
  const [inputError, setInputError] = useState<InputError | null>(null);

  useEffect(() => {
    loadReadAccess();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!loaded) {
    return loadFailed
      ? <ErrorText role="alert">{t('adminReadAccess.loadFailed')}</ErrorText>
      : <p>{t('common.loading')}</p>;
  }

  const changeNewEmail = (value: string) => {
    setNewEmail(value);
    setInputError(null);
  };

  const add = (value: string) => {
    const email = normalizeEmail(value);
    // As the server checks it: the address is that of a sign-in by code
    if (!isSendableEmail(email)) {
      setInputError('invalidEmail');
      return;
    }
    if (emails.includes(email)) {
      setInputError('duplicateEmail');
      return;
    }
    setInputError(null);
    grantReadAccess(email);
    setNewEmail('');
  };

  return (
    <div>
      {inputError && (
        <ErrorText role="alert">{t(`adminReadAccess.${inputError}`)}</ErrorText>
      )}
      {changeFailure && (
        <ErrorText role="alert">{t(CHANGE_FAILURE_MESSAGES[changeFailure])}</ErrorText>
      )}
      {loadFailed && (
        <ErrorText role="alert">{t('adminReadAccess.loadFailed')}</ErrorText>
      )}
      <ItemList
        items={emails}
        newItem={newEmail}
        newItemInputType="email"
        placeholder={t('adminReadAccess.emailPlaceholder')}
        changeNewItem={changeNewEmail}
        addItem={add}
        removeItem={revokeReadAccess}
      />
      <div role="status">
        {pending > 0 && <MutedText>{t('adminReadAccess.saving')}</MutedText>}
      </div>
      {emails.length === 0 && pending === 0 && (
        <MutedText>{t('adminReadAccess.empty')}</MutedText>
      )}
    </div>
  );
};

ReadAccessEmailList.propTypes = {
  readAccess: PropTypes.shape({
    emails: PropTypes.arrayOf(PropTypes.string).isRequired,
    loaded: PropTypes.bool.isRequired,
    loadFailed: PropTypes.bool.isRequired,
    pending: PropTypes.number.isRequired,
    changeFailure: PropTypes.oneOf(['too-many-entries', 'invalid', 'failed', null]),
  }).isRequired,
  loadReadAccess: PropTypes.func.isRequired,
  grantReadAccess: PropTypes.func.isRequired,
  revokeReadAccess: PropTypes.func.isRequired,
};

export default ReadAccessEmailList;
