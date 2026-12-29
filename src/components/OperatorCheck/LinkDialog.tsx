import React, {useEffect} from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import {Field, Form} from 'react-final-form';
import ModalDialog from '../ModalDialog';
import Button from '../Button';
import Dropdown from '../Dropdown';
import {
  LinkCandidate,
  LinkCandidatesState,
  MatchRow,
  MovementType,
} from '../../modules/movementDetections/types';
import {compatibleMovementTypes, movementTypeLabelKey, Translate} from './labels';
import {ButtonRow, Group, GroupLabel, Hint, Title} from './dialogStyles';

const Empty = styled.p`
  font-style: italic;
`;

export interface LinkPayload {
  action: 'link';
  movement: {type: MovementType; key: string};
}

export const candidateKey = (candidate: LinkCandidate) => `${candidate.type}:${candidate.key}`;

export const candidateLabel = (t: Translate, candidate: LinkCandidate): string => {
  const text = t('operatorCheck.link.option', {
    time: candidate.time,
    immatriculation: candidate.immatriculation,
    type: t(movementTypeLabelKey(candidate.type)),
  });
  return candidate.runway ? `${text} · ${t('operatorCheck.row.runway', {runway: candidate.runway})}` : text;
};

export const compatibleCandidates = (row: MatchRow, candidates: LinkCandidate[]): LinkCandidate[] => {
  const types = compatibleMovementTypes(row);
  return candidates.filter(candidate => types.includes(candidate.type));
};

interface LinkDialogProps {
  row: MatchRow;
  date: string;
  linkCandidates: LinkCandidatesState;
  loadLinkCandidates: (date: string) => void;
  onConfirm: (payload: LinkPayload) => void;
  onCancel: () => void;
}

interface LinkValues {
  movement?: string;
}

const LinkDialog = ({row, date, linkCandidates, loadLinkCandidates, onConfirm, onCancel}: LinkDialogProps) => {
  const {t: translate} = useTranslation();
  const t = translate as unknown as Translate;

  useEffect(() => {
    loadLinkCandidates(date);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  const loading = linkCandidates.loading || linkCandidates.date !== date;
  const candidates = loading ? [] : compatibleCandidates(row, linkCandidates.data);
  const options = candidates.map(candidate => ({
    key: candidateKey(candidate),
    label: candidateLabel(t, candidate),
    candidate,
  }));

  const renderBody = (values: LinkValues) => {
    if (loading) {
      return <p>{t('common.loading')}</p>;
    }
    if (options.length === 0) {
      return <Empty>{t('operatorCheck.link.noCandidates')}</Empty>;
    }
    return (
      <Field name="movement">
        {({input}) => (
          <Group>
            <GroupLabel htmlFor="operator-check-link-movement">{t('operatorCheck.link.movement')}</GroupLabel>
            <Dropdown
              inputId="operator-check-link-movement"
              options={options}
              value={input.value || values.movement}
              onChange={value => input.onChange(value)}
              optionRenderer={option => <div>{option.label}</div>}
              valueRenderer={option => (option ? option.label : '')}
              optionFilter={(list, filter) => list.filter(option =>
                String(option.label).toLowerCase().includes(filter.toLowerCase()))}
              mustSelect
              // A day's movements are a bounded list: show all of them.
              optionsRenderLimit={options.length}
              noOptionsText={t('operatorCheck.link.noCandidates')}
              dataCy="operator-check-link-movement"
            />
          </Group>
        )}
      </Field>
    );
  };

  const content = (
    <Form<LinkValues>
      onSubmit={values => {
        const option = options.find(o => o.key === values.movement);
        if (option) {
          onConfirm({action: 'link', movement: {type: option.candidate.type, key: option.candidate.key}});
        }
      }}
    >
      {({handleSubmit, values}) => (
        <form onSubmit={handleSubmit} noValidate>
          <Title>{t('operatorCheck.link.title')}</Title>
          {renderBody(values)}
          {!row.registration && <Hint>{t('operatorCheck.link.rememberHint')}</Hint>}
          <ButtonRow>
            <Button label={t('common.cancel')} onClick={onCancel} neutral/>
            <Button
              type="submit"
              label={t('operatorCheck.link.confirm')}
              icon="link"
              primary
              disabled={!options.some(o => o.key === values.movement)}
              dataCy="operator-check-link-confirm"
            />
          </ButtonRow>
        </form>
      )}
    </Form>
  );
  return <ModalDialog content={content} onBlur={onCancel}/>;
};

export default LinkDialog;
