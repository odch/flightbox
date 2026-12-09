import React from 'react';
import {useTranslation} from 'react-i18next';
import {Field, Form} from 'react-final-form';
import ModalDialog from '../ModalDialog';
import Button from '../Button';
import SingleSelect from '../SingleSelect';
import ValidationMessage from '../LabeledComponent/ValidationMessage';
import {CloseResolution, ReviewReason} from '../../modules/movementDetections/types';
import {CLOSE_REASONS, CLOSE_RESOLUTIONS, reasonLabelKey, resolutionLabelKey, Translate} from './labels';
import {ButtonRow, Group, GroupLabel, NOTE_MAX_LENGTH, NoteArea, Title} from './dialogStyles';

export interface CloseValues {
  resolution?: CloseResolution;
  reason?: ReviewReason;
  note?: string;
}

export interface ClosePayload {
  action: 'close';
  resolution: CloseResolution;
  reason: ReviewReason;
  note?: string;
}

export const validate = (values: CloseValues, t: Translate) => {
  const errors: Partial<Record<keyof CloseValues, string>> = {};
  if (!values.resolution || !CLOSE_RESOLUTIONS.includes(values.resolution)) {
    errors.resolution = 'required';
  }
  const reasons = values.resolution ? CLOSE_REASONS[values.resolution] || [] : [];
  if (!values.reason || !reasons.includes(values.reason)) {
    errors.reason = 'required';
  }
  if (values.reason === 'other' && !(values.note || '').trim()) {
    errors.note = t('operatorCheck.close.noteRequired');
  }
  return errors;
};

export const toPayload = (values: CloseValues): ClosePayload => {
  const note = (values.note || '').trim();
  const payload: ClosePayload = {
    action: 'close',
    resolution: values.resolution as CloseResolution,
    reason: values.reason as ReviewReason,
  };
  if (note) {
    payload.note = note;
  }
  return payload;
};

interface CloseDialogProps {
  onConfirm: (payload: ClosePayload) => void;
  onCancel: () => void;
}

const CloseDialog = ({onConfirm, onCancel}: CloseDialogProps) => {
  const {t: translate} = useTranslation();
  const t = translate as unknown as Translate;

  const content = (
    <Form<CloseValues>
      onSubmit={values => onConfirm(toPayload(values))}
      validate={values => validate(values, t)}
    >
      {({handleSubmit, form, values}) => (
        <form onSubmit={handleSubmit} noValidate>
          <Title>{t('operatorCheck.close.title')}</Title>
          <Field name="resolution">
            {({input}) => (
              <Group role="group" aria-labelledby="operator-check-close-resolution-label">
                <GroupLabel as="div" id="operator-check-close-resolution-label">{t('operatorCheck.close.resolution')}</GroupLabel>
                <SingleSelect
                  items={CLOSE_RESOLUTIONS.map(value => ({value, label: t(resolutionLabelKey(value))}))}
                  value={input.value || undefined}
                  onChange={e => {
                    if (e.target.value !== input.value) {
                      input.onChange(e.target.value);
                      form.change('reason', undefined);
                    }
                  }}
                  dataCy="operator-check-close-resolution"
                />
              </Group>
            )}
          </Field>
          {values.resolution && (
            <Field name="reason">
              {({input}) => (
                <Group role="group" aria-labelledby="operator-check-close-reason-label">
                  <GroupLabel as="div" id="operator-check-close-reason-label">{t('operatorCheck.close.reason')}</GroupLabel>
                  <SingleSelect
                    key={values.resolution}
                    items={(CLOSE_REASONS[values.resolution as CloseResolution] || [])
                      .map(value => ({value, label: t(reasonLabelKey(value))}))}
                    value={input.value || undefined}
                    onChange={e => input.onChange(e.target.value)}
                    orientation="vertical"
                    dataCy="operator-check-close-reason"
                  />
                </Group>
              )}
            </Field>
          )}
          <Field name="note">
            {({input, meta}) => (
              <Group>
                <GroupLabel htmlFor="operator-check-close-note">{t('operatorCheck.close.note')}</GroupLabel>
                {meta.error && (meta.touched || meta.submitFailed) && <ValidationMessage error={meta.error}/>}
                <NoteArea
                  {...input}
                  id="operator-check-close-note"
                  maxLength={NOTE_MAX_LENGTH}
                  data-cy="operator-check-close-note"
                />
              </Group>
            )}
          </Field>
          <ButtonRow>
            <Button label={t('common.cancel')} onClick={onCancel} neutral/>
            <Button
              type="submit"
              label={t('operatorCheck.close.confirm')}
              icon="done"
              primary
              disabled={!values.resolution || !values.reason}
              dataCy="operator-check-close-confirm"
            />
          </ButtonRow>
        </form>
      )}
    </Form>
  );
  return <ModalDialog content={content} onBlur={onCancel}/>;
};

export default CloseDialog;
