import React, { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Form } from 'react-final-form';
import styled from 'styled-components';
import LabeledBox from '../LabeledBox';
import Button from '../Button';
import SuccessMessage from '../SuccessMessage';
import useSavedHint from '../SuccessMessage/useSavedHint';
import { renderTextArea } from '../wizards/renderField';
import type { HelpTextState } from '../../modules/settings/helpText/reducer';

// The same limit as on the server (functions/settings/domain/helpText.js)
export const MAX_HELP_TEXT_LENGTH = 2000;

// The text area at full width, in the size of the PPR texts
const TextField = styled.div`
  & > div {
    width: 100%;
    margin-right: 0;
    margin-bottom: 0;
  }

  & textarea {
    font-size: 1.1em;
    line-height: 1.4;
  }
`;

const HelpText = styled.p`
  color: #666;
  font-size: 0.9em;
  margin: 0.25em 0 1em 0;
`;

const Warning = styled.p`
  color: ${props => props.theme.colors.danger};
  margin: 0;
`;

const SaveError = styled.p`
  color: ${props => props.theme.colors.danger};
  margin: 0 0 1em 0;
`;

// Right-aligned, the confirmation of a save before the button
const Buttons = styled.div`
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 0.5em 1em;
`;

// A live region in its place, so screen readers announce the confirmation:
// they announce changes of a live region, not a new one with its text
const SavedStatus = styled.span`
  display: flex;
`;

interface HelpTextFormProps {
  helpText: HelpTextState;
  loadHelpText: () => void;
  saveHelpText: (text: string | null) => void;
}

interface HelpTextValues {
  text?: string;
}

/**
 * The notes of the aerodrome at the top of the help page, as admins edit
 * them. Saved through the API, an empty text removes them.
 */
const HelpTextForm = ({ helpText, loadHelpText, saveHelpText }: HelpTextFormProps) => {
  const { t } = useTranslation();

  // Each time the tab opens, so the form starts from the stored text
  useEffect(() => {
    loadHelpText();
  }, [loadHelpText]);

  const initialValues = useMemo(() => ({ text: helpText.text || '' }), [helpText.text]);

  // Confirms each save of this visit for a while, as the PPR settings do;
  // not the result of a save that is there already
  const { visible: savedHintVisible, show: showSavedHint, hide: hideSavedHint } = useSavedHint();
  const wasSaving = useRef(helpText.saving);
  useEffect(() => {
    if (helpText.saving === wasSaving.current) {
      return;
    }
    wasSaving.current = helpText.saving;
    if (helpText.saving) {
      hideSavedHint();
    } else if (helpText.saved) {
      showSavedHint();
    }
  }, [helpText.saving, helpText.saved, showSavedHint, hideSavedHint]);

  if (helpText.loadFailed) {
    return (
      <LabeledBox label={t('helpText.title')}>
        <Warning role="alert">{t('helpText.loadFailed')}</Warning>
      </LabeledBox>
    );
  }

  // Not before the load of this visit: the form would start over when it
  // ends, also while the admin types
  if (!helpText.loaded || helpText.loading) {
    return null;
  }

  const validate = (values: HelpTextValues) =>
    (values.text || '').trim().length > MAX_HELP_TEXT_LENGTH
      ? { text: t('helpText.tooLong', { max: MAX_HELP_TEXT_LENGTH }) }
      : {};

  // As saved: trimmed, null without a text
  const textOf = (values: HelpTextValues) => (values.text || '').trim() || null;

  const handleSubmit = (values: HelpTextValues) => {
    saveHelpText(textOf(values));
  };

  return (
    <LabeledBox label={t('helpText.title')}>
      <Form onSubmit={handleSubmit} validate={validate} initialValues={initialValues}>
        {({ handleSubmit, values }) => {
          // Not for spaces at the start or end only, which the save drops
          const changed = textOf(values) !== helpText.text;
          return (
            <form onSubmit={handleSubmit} data-cy="help-text-form">
              <TextField>
                <Field
                  name="text"
                  component={renderTextArea}
                  rows={8}
                  maxLength={MAX_HELP_TEXT_LENGTH}
                  label={t('helpText.text')}
                />
              </TextField>
              <HelpText>{t('helpText.textHelp')}</HelpText>
              {helpText.saveFailed && <SaveError role="alert">{t('helpText.saveFailed')}</SaveError>}
              <Buttons>
                {/* While the field holds the saved text */}
                <SavedStatus role="status" data-cy="help-text-saved-status">
                  {savedHintVisible && !changed && (
                    <SuccessMessage data-cy="help-text-saved">{t('common.saved')}</SuccessMessage>
                  )}
                </SavedStatus>
                <Button
                  type="submit"
                  label={t('common.save')}
                  icon="save"
                  disabled={!changed || helpText.saving}
                  loading={helpText.saving}
                  primary
                  dataCy="help-text-save"
                />
              </Buttons>
            </form>
          );
        }}
      </Form>
    </LabeledBox>
  );
};

export default HelpTextForm;
