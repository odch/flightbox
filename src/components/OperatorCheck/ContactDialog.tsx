import React from 'react';
import {useTranslation} from 'react-i18next';
import {Field, Form} from 'react-final-form';
import ModalDialog from '../ModalDialog';
import Button from '../Button';
import {ButtonRow, Group, GroupLabel, NOTE_MAX_LENGTH, NoteArea, Title} from './dialogStyles';

interface ContactDialogProps {
  onConfirm: (payload: {action: 'contact'; note?: string}) => void;
  onCancel: () => void;
}

interface ContactValues {
  note?: string;
}

const ContactDialog = ({onConfirm, onCancel}: ContactDialogProps) => {
  const {t} = useTranslation();
  const content = (
    <Form<ContactValues>
      onSubmit={values => {
        const note = (values.note || '').trim();
        onConfirm(note ? {action: 'contact', note} : {action: 'contact'});
      }}
    >
      {({handleSubmit}) => (
        <form onSubmit={handleSubmit} noValidate>
          <Title>{t('operatorCheck.contact.title')}</Title>
          <Field name="note">
            {({input}) => (
              <Group>
                <GroupLabel htmlFor="operator-check-contact-note">{t('operatorCheck.contact.note')}</GroupLabel>
                <NoteArea
                  {...input}
                  id="operator-check-contact-note"
                  maxLength={NOTE_MAX_LENGTH}
                  data-cy="operator-check-contact-note"
                />
              </Group>
            )}
          </Field>
          <ButtonRow>
            <Button label={t('common.cancel')} onClick={onCancel} neutral/>
            <Button
              type="submit"
              label={t('operatorCheck.contact.confirm')}
              icon="save"
              primary
              dataCy="operator-check-contact-confirm"
            />
          </ButtonRow>
        </form>
      )}
    </Form>
  );
  return <ModalDialog content={content} onBlur={onCancel}/>;
};

export default ContactDialog;
