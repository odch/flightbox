import React from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';
import ModalDialog from '../ModalDialog';
import Button from '../Button';
import { toPassengerCount } from '../../util/passengerCount';

const Heading = styled.div`
  font-size: 1.5em;
  margin-bottom: 1em;
`;

const Message = styled.div`
  margin-bottom: 2em;
`;

const DialogButton = styled(Button)`
  @media(max-width: 800px) {
    width: 100%;
  }
`;

const CancelButton = styled(DialogButton)`
  float: left;
`;

const ConfirmButton = styled(DialogButton)`
  float: right;

  /* Apart from the other button, also where the short message leaves the
     dialog no wider than both */
  @media(min-width: 801px) {
    margin-left: 1em;
  }

  @media(max-width: 800px) {
    margin-top: 1em;
    margin-bottom: 1em;
  }
`;

interface PassengerCountConfirmationDialogProps {
  onConfirm: () => void;
  onCancel: () => void;
  // The values of the wizard, with the passenger count entered
  formValues?: Record<string, unknown>;
}

// Asked when the passenger count is above the threshold of the project config
// (confirmPassengerCountAbove), to catch typos such as 22 for 2. Like the
// question for an unknown aerodrome, the pilot changes the entry or confirms it.
const PassengerCountConfirmationDialog = ({
  onConfirm,
  onCancel,
  formValues,
}: PassengerCountConfirmationDialogProps) => {
  const { t } = useTranslation();
  const count = toPassengerCount(formValues?.passengerCount);
  const content = (
    <div>
      <Heading>{t('passengerCountDialog.heading')}</Heading>
      <Message>
        {t('passengerCountDialog.message', { count })} {t('passengerCountDialog.question')}
      </Message>
      <div>
        <ConfirmButton
          label={t('passengerCountDialog.confirm')}
          icon="done"
          onClick={onConfirm}
          dataCy="passenger-count-confirmation-dialog-confirm"
          danger
        />
        <CancelButton
          label={t('passengerCountDialog.change')}
          onClick={onCancel}
          dataCy="passenger-count-confirmation-dialog-change"
          neutral
        />
      </div>
    </div>
  );

  return <ModalDialog content={content} onBlur={onCancel} fullWidthThreshold={800}/>;
};

export default PassengerCountConfirmationDialog;
