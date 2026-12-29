import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Form } from 'react-final-form';
import styled from 'styled-components';
import Button from '../Button';
import SuccessMessage from '../SuccessMessage';
import PrivacyPolicy, { CURRENT_TEXT_VERSION } from '../PrivacyPolicy';
import type { PrivacyPolicyFacts } from '../PrivacyPolicy/facts';
import { renderInputField, renderSingleSelect, renderTextArea } from '../wizards/renderField';
import type { PrivacyPolicyState } from '../../modules/settings/privacyPolicy/reducer';
import type { PrivacyPolicyDetails, RetentionPeriods } from '../../modules/settings/privacyPolicy/types';
import { MAX_LENGTHS, PrivacyPolicyValues, validatePrivacyPolicy } from './validatePrivacyPolicy';
import { Buttons, ErrorText, FieldRow, HelpText, SavedStatus } from './styles';

const Preview = styled.div`
  max-height: 32em;
  overflow-y: auto;
  margin: 0 0 1.5em;
  padding: 1.5em;
  border: 1px solid #ddd;
  background-color: #fff;
`;

const trimmed = (value?: string) => (value || '').trim();

interface GeneratedPolicyFormProps {
  privacyPolicy: PrivacyPolicyState;
  // The aerodrome's link leads to the page
  linked: boolean;
  retention: RetentionPeriods;
  retentionMissing: boolean;
  facts: PrivacyPolicyFacts;
  customsAvailable: boolean;
  publishPrivacyPolicy: (details: PrivacyPolicyDetails) => void;
}

/** The entries of the policy Flightbox builds, its preview and publishing */
const GeneratedPolicyForm = ({
  privacyPolicy,
  linked,
  retention,
  retentionMissing,
  facts,
  customsAvailable,
  publishPrivacyPolicy,
}: GeneratedPolicyFormProps) => {
  const { t } = useTranslation();
  const [previewShown, setPreviewShown] = useState(false);
  const { details: { policy }, publishing, published, publishFailed } = privacyPolicy;

  const initialValues: PrivacyPolicyValues = useMemo(() => ({
    operator: policy?.operator || '',
    address: policy?.address || '',
    email: policy?.email || '',
    customs: (policy ? policy.customs : customsAvailable) ? 'yes' : 'no',
    additions: policy?.additions || '',
  }), [policy, customsAvailable]);

  // As the server stores them. The preview has the current text, so that is
  // the one published.
  const detailsOf = (values: PrivacyPolicyValues): PrivacyPolicyDetails => ({
    operator: trimmed(values.operator),
    address: trimmed(values.address),
    email: trimmed(values.email),
    customs: values.customs === 'yes',
    additions: trimmed(values.additions) || null,
    textVersion: CURRENT_TEXT_VERSION,
  });

  const validate = (values: PrivacyPolicyValues) =>
    Object.fromEntries(Object.entries(validatePrivacyPolicy(values))
      .map(([field, error]) => [field, t(`privacyPolicy.errors.${error}`)]));

  const outdated = linked && policy !== null && policy.textVersion < CURRENT_TEXT_VERSION;

  const field = (name: keyof PrivacyPolicyValues, component: any, options: object = {}, help?: string) => (
    <FieldRow>
      <Field name={name} component={component} label={t(`privacyPolicy.${name}`)} {...options}/>
      {help && <HelpText>{help}</HelpText>}
    </FieldRow>
  );

  // Placeholders keep the preview readable before everything is entered
  const previewDetails = (values: PrivacyPolicyValues): PrivacyPolicyDetails => {
    const details = detailsOf(values);
    return {
      ...details,
      operator: details.operator || `[${t('privacyPolicy.operator')}]`,
      address: details.address || `[${t('privacyPolicy.address')}]`,
      email: details.email || `[${t('privacyPolicy.email')}]`,
    };
  };

  return (
    <Form
      onSubmit={(values: PrivacyPolicyValues) => publishPrivacyPolicy(detailsOf(values))}
      validate={validate}
      initialValues={initialValues}
      keepDirtyOnReinitialize={policy === null}
    >
      {({ handleSubmit, values, dirty }) => (
        <form onSubmit={handleSubmit} data-cy="privacy-policy-form">
          {outdated && <ErrorText as="p">{t('privacyPolicy.outdated')}</ErrorText>}

          {field('operator', renderInputField, { maxLength: MAX_LENGTHS.operator }, t('privacyPolicy.operatorHelp'))}
          {field('address', renderTextArea, { rows: 2, maxLength: MAX_LENGTHS.address })}
          {field('email', renderInputField, { type: 'email', maxLength: MAX_LENGTHS.email }, t('privacyPolicy.emailHelp'))}
          {field('customs', renderSingleSelect, {
            items: [
              { value: 'yes', label: t('common.yes') },
              { value: 'no', label: t('common.no') },
            ],
          })}
          {field('additions', renderTextArea, { rows: 3, maxLength: MAX_LENGTHS.additions },
            t('privacyPolicy.additionsHelp'))}

          {previewShown && (
            <Preview id="privacy-policy-preview" data-cy="privacy-policy-preview" tabIndex={0}>
              <PrivacyPolicy details={previewDetails(values)} facts={facts} retention={retention}/>
            </Preview>
          )}

          {retentionMissing && <ErrorText>{t('privacyPolicy.retentionMissing')}</ErrorText>}
          {publishFailed && <ErrorText role="alert">{t('privacyPolicy.publishFailed')}</ErrorText>}
          <Buttons>
            <SavedStatus role="status">
              {published && !dirty && linked && <SuccessMessage>{t('privacyPolicy.published')}</SuccessMessage>}
            </SavedStatus>
            <Button
              label={t(previewShown ? 'privacyPolicy.hidePreview' : 'privacyPolicy.showPreview')}
              icon="visibility"
              onClick={() => setPreviewShown(!previewShown)}
              ariaExpanded={previewShown}
              ariaControls="privacy-policy-preview"
              dataCy="privacy-policy-preview-toggle"
            />
            <Button
              type="submit"
              label={t('privacyPolicy.publish')}
              icon="publish"
              disabled={retentionMissing || publishing || (linked && !dirty && !outdated)}
              loading={publishing}
              primary
              dataCy="privacy-policy-publish"
            />
          </Buttons>
        </form>
      )}
    </Form>
  );
};

export default GeneratedPolicyForm;
