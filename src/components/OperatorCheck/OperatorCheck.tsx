import React, {useState} from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import LabeledBox from '../LabeledBox';
import DeleteDialog from '../DeleteDialog';
import MaterialIcon from '../MaterialIcon';
import DescriptionText from '../AdminPage/DescriptionText';
import DayNavigator from './DayNavigator';
import {SourceWarnings, SourceWindows, hasSourceData} from './Sources';
import Section from './Section';
import {SECTIONS, rowsBySection} from './sections';
import RowList from './RowList';
import ContactDialog from './ContactDialog';
import CloseDialog from './CloseDialog';
import LinkDialog from './LinkDialog';
import {detectionIdsOf} from './labels';
import {
  ActionError,
  DayData,
  LinkCandidatesState,
  PerformActionPayload,
  PilotsEntry,
} from '../../modules/movementDetections/types';

const ErrorText = styled.p`
  color: ${props => props.theme.colors.danger};
`;

const Empty = styled.p`
  font-style: italic;
`;

const NothingToCheck = styled.p`
  display: flex;
  align-items: center;
  gap: 0.5em;
  margin: 0 0 1em 0;
  font-weight: bold;
`;

const Attribution = styled.p`
  margin: 0.75em 0 0 0;
  color: #888;
  font-size: 0.8em;
`;

export interface OperatorCheckProps {
  date: string;
  day: {loading: boolean; data: DayData | null};
  pendingActions: Record<string, true>;
  actionError: ActionError | null;
  pilots: Record<string, PilotsEntry>;
  linkCandidates: LinkCandidatesState;
  setDate: (date: string) => void;
  performAction: (payload: PerformActionPayload) => void;
  loadPilots: (registration: string) => void;
  loadLinkCandidates: (date: string) => void;
  recordFromRow: (rowId: string) => void;
  editFromRow: (rowId: string) => void;
  watchDayStart: () => void;
  watchDayStop: () => void;
}

type DialogType = 'contact' | 'close' | 'link' | 'unlink';

const OperatorCheck = (props: OperatorCheckProps) => {
  const {t} = useTranslation();
  const [dialog, setDialog] = useState<{type: DialogType; rowId: string} | null>(null);

  const {day} = props;
  const data = day.data;
  const rows = data && data.match ? data.match.rows : undefined;
  const dialogRow = dialog && rows ? rows[dialog.rowId] : undefined;

  const open = (type: DialogType) => (rowId: string) => setDialog({type, rowId});
  const closeDialog = () => setDialog(null);

  const perform = (rowId: string, payload: Omit<PerformActionPayload, 'detectionIds'>) => {
    const row = rows ? rows[rowId] : undefined;
    const detectionIds = row ? detectionIdsOf(row) : [];
    if (detectionIds.length > 0) {
      props.performAction({...payload, detectionIds} as PerformActionPayload);
    }
  };

  const confirm = (payload: Omit<PerformActionPayload, 'detectionIds'>) => {
    if (dialog) {
      perform(dialog.rowId, payload);
    }
    setDialog(null);
  };

  const renderContent = () => {
    if (data === null) {
      return day.loading
        ? <p>{t('common.loading')}</p>
        : <Empty>{t('operatorCheck.noData')}</Empty>;
    }
    const sections = rowsBySection(rows);
    const isEmpty = SECTIONS.every(name => sections[name].length === 0);
    return (
      <>
        <SourceWarnings sources={data.sources}/>
        {props.actionError && (
          <ErrorText role="alert">
            {props.actionError.origin === 'linkAfterSave'
              ? t('operatorCheck.errors.linkAfterSave')
              : t(`operatorCheck.errors.${props.actionError.code}`)}
          </ErrorText>
        )}
        {isEmpty && <Empty>{t('operatorCheck.empty')}</Empty>}
        {!isEmpty && sections.todo.length === 0 && hasSourceData(data.sources) && (
          <NothingToCheck>
            <MaterialIcon icon="done" size={20}/>
            {t('operatorCheck.nothingToCheck')}
          </NothingToCheck>
        )}
        {SECTIONS.filter(name => sections[name].length > 0).map(name => (
          <Section key={name} name={name} count={sections[name].length}>
            <RowList
              entries={sections[name]}
              pendingActions={props.pendingActions}
              pilots={props.pilots}
              onRecord={props.recordFromRow}
              onEdit={props.editFromRow}
              onLink={open('link')}
              onContact={open('contact')}
              onClose={open('close')}
              onReopen={rowId => perform(rowId, {action: 'reopen'})}
              onUnlink={open('unlink')}
              onLoadPilots={props.loadPilots}
            />
          </Section>
        ))}
        <SourceWindows sources={data.sources}/>
      </>
    );
  };

  return (
    <LabeledBox label={t('operatorCheck.title')}>
      <DescriptionText>{t('operatorCheck.description')}</DescriptionText>
      <DayNavigator date={props.date} onChange={props.setDate}/>
      {renderContent()}
      <Attribution>{t('operatorCheck.attribution')}</Attribution>
      {dialog && dialogRow && dialog.type === 'contact' && (
        <ContactDialog onConfirm={confirm} onCancel={closeDialog}/>
      )}
      {dialog && dialogRow && dialog.type === 'close' && (
        <CloseDialog onConfirm={confirm} onCancel={closeDialog}/>
      )}
      {dialog && dialogRow && dialog.type === 'link' && (
        <LinkDialog
          row={dialogRow}
          date={props.date}
          linkCandidates={props.linkCandidates}
          loadLinkCandidates={props.loadLinkCandidates}
          onConfirm={confirm}
          onCancel={closeDialog}
        />
      )}
      {dialog && dialogRow && dialog.type === 'unlink' && (
        <DeleteDialog
          question={t('operatorCheck.unlink.question')}
          confirmLabel={t('operatorCheck.unlink.confirm')}
          confirmIcon="close"
          onConfirm={() => confirm(dialogRow.movement
            ? {action: 'unlink', movement: {type: dialogRow.movement.type, key: dialogRow.movement.key}}
            : {action: 'unlink'})}
          onCancel={closeDialog}
        />
      )}
    </LabeledBox>
  );
};

export default OperatorCheck;
