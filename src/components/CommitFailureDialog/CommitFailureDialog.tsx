import PropTypes from 'prop-types';
import React from 'react';
import { useTranslation } from 'react-i18next';
import ModalDialog from '../ModalDialog';
import Heading from './Heading';
import ErrorMessage from './ErrorMessage';
import CloseButton from './CloseButton';

const CommitFailureDialog = props => {
  const { t } = useTranslation();
  const content = (
    <div>
      <Heading>{t('commitFailure.heading')}</Heading>
      <div data-cy="commit-failure-message">{props.hint || t('commitFailure.message')}</div>
      {props.fields && props.fields.length > 0 && (
        <ul data-cy="commit-failure-fields">
          {props.fields.map(field => <li key={field}>{field}</li>)}
        </ul>
      )}
      {props.errorMsg && <ErrorMessage>{props.errorMsg}</ErrorMessage>}
      <div>
        <CloseButton label={t('commitFailure.closeButton')} onClick={props.onClose} flat dataCy="commit-failure-close"/>
      </div>
    </div>
  );

  return <ModalDialog content={content} onBlur={props.onClose}/>;
};

CommitFailureDialog.propTypes = {
  onClose: PropTypes.func.isRequired,
  errorMsg: PropTypes.string,
  // What the failure means for the user, in place of the generic message.
  hint: PropTypes.string,
  // The names of the refused fields.
  fields: PropTypes.arrayOf(PropTypes.string),
};

export default CommitFailureDialog;
