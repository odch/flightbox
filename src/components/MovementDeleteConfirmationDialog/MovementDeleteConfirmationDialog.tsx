import PropTypes from 'prop-types';
import React, { Component } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';
import Button from '../Button';
import ModalDialog from '../ModalDialog';
import ErrorMessage from '../CommitFailureDialog/ErrorMessage';
import dates from '../../util/dates';

const Question = styled.div`
  font-size: 1.5em;
  margin-bottom: 1em;
`;

const Data = styled.div`
  margin-bottom: 1em;
`;

const DataItem = styled.div`
  margin-bottom: 0.3em;
`;

const DialogButton = styled(Button)`
  @media(max-width: 600px) {
    width: 100%;
  }
`;

const DeleteButton = styled(DialogButton)`
  float: right;
  
  @media(max-width: 600px) {
    margin-top: 1em;
    margin-bottom: 1em;
  }
`;

const MovementDeleteConfirmationDialog = props => {
  const { t } = useTranslation();
  const {item, hide, confirm, failure, deleting} = props;

  const date = dates.formatDate(item.date);
  const time = dates.formatTime(item.date, item.time);

  const content = (
    <div>
      <Question>{t('movement.deleteConfirm.question')}</Question>
      <Data>
        <DataItem>{t('movement.deleteConfirm.immatriculation')} {item.immatriculation}</DataItem>
        <DataItem>{t('movement.deleteConfirm.pilot')} {item.lastname}</DataItem>
        <DataItem>{t('movement.deleteConfirm.date')} {date}</DataItem>
        <DataItem>{t('movement.deleteConfirm.time')} {time}</DataItem>
      </Data>
      {failure && (
        <ErrorMessage data-cy="delete-error" data-failure={failure}>{t(`movement.deleteConfirm.${failure}`)}</ErrorMessage>
      )}
      <div>
        <DeleteButton label={t('movement.deleteConfirm.deleteButton')} icon="delete" onClick={() => {
          confirm(item.type, item.key, hide);
        }} danger dataCy="delete-confirm" disabled={deleting === true} loading={deleting === true}/>
        <DialogButton label={t('movement.deleteConfirm.cancelButton')} onClick={hide} neutral dataCy="delete-cancel"/>
      </div>
    </div>
  );
  return <ModalDialog content={content} onBlur={hide}/>;
};

MovementDeleteConfirmationDialog.propTypes = {
  item: PropTypes.object.isRequired,
  confirm: PropTypes.func.isRequired,
  hide: PropTypes.func.isRequired,
  // Why the last delete failed (the dialog stays open): 'locked' or 'failed'
  failure: PropTypes.oneOf(['locked', 'failed']),
  // The delete of this movement is running: spinner, no second click
  deleting: PropTypes.bool,
};

export default MovementDeleteConfirmationDialog;
