import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Form } from 'react-final-form';
import styled from 'styled-components';
import Button from '../Button';
import { renderInputField } from '../wizards/renderField';
import { isWebAddress } from './validatePrivacyPolicy';
import { Buttons, ErrorText, FieldRow, HelpText } from './styles';

const Confirmation = styled.label`
  display: flex;
  align-items: flex-start;
  gap: 0.75em;
  margin-bottom: 1.5em;
  line-height: 1.4;
  cursor: pointer;

  input {
    flex: none;
    margin-top: 0.25em;
  }
`;

interface OwnPolicyValues {
  privacyPolicyUrl?: string;
  confirmed?: boolean;
}

interface OwnPolicyFormProps {
  // The own link stored, if that is what is shown
  url: string | null;
  saving: boolean;
  retentionMissing: boolean;
  setPrivacyPolicyUrl: (url: string | null) => void;
}

/**
 * The link to a policy the aerodrome wrote itself. Aerodromes tend to enter
 * that of their website, which says nothing about Flightbox: hence the
 * confirmation.
 */
const OwnPolicyForm = ({ url, saving, retentionMissing, setPrivacyPolicyUrl }: OwnPolicyFormProps) => {
  const { t } = useTranslation();
  const initialValues: OwnPolicyValues = useMemo(() => ({ privacyPolicyUrl: url || '', confirmed: false }), [url]);

  const urlOf = (values: OwnPolicyValues) => (values.privacyPolicyUrl || '').trim();

  const validate = (values: OwnPolicyValues) => {
    const value = urlOf(values);
    return value !== '' && !isWebAddress(value) ? { privacyPolicyUrl: t('privacyPolicy.errors.url') } : {};
  };

  return (
    <Form
      onSubmit={(values: OwnPolicyValues) => setPrivacyPolicyUrl(urlOf(values) || null)}
      validate={validate}
      initialValues={initialValues}
    >
      {({ handleSubmit, values }) => {
        const value = urlOf(values);
        // An empty address removes the link, which needs no confirmation
        const removes = value === '' && url !== null;
        const complete = value !== '' && value !== url && values.confirmed === true && !retentionMissing;
        return (
          <form onSubmit={handleSubmit} data-cy="own-privacy-policy-form">
            <FieldRow>
              <Field
                name="privacyPolicyUrl"
                type="url"
                label={t('privacy.privacyPolicyUrl')}
                component={renderInputField}
              />
              <HelpText>{t('privacy.privacyPolicyUrlHelp')}</HelpText>
            </FieldRow>
            <Confirmation>
              <Field name="confirmed" type="checkbox" component="input" data-cy="ownPolicyConfirmed"/>
              <span>{t('privacyPolicy.ownConfirmation')}</span>
            </Confirmation>
            {retentionMissing && <ErrorText>{t('privacyPolicy.retentionMissing')}</ErrorText>}
            <Buttons>
              <Button
                type="submit"
                label={t('common.save')}
                icon="save"
                disabled={saving || !(removes || complete)}
                loading={saving}
                primary
                dataCy="own-privacy-policy-save"
              />
            </Buttons>
          </form>
        );
      }}
    </Form>
  );
};

export default OwnPolicyForm;
