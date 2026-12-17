import React, {useState} from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import Button from '../Button';
import MaterialIcon from '../MaterialIcon';
import {MatchRow} from '../../modules/movementDetections/types';
import {editTargetOf} from '../../modules/movementDetections/selectors';
import {detectionIdsOf} from './labels';

export type RowActionName = 'record' | 'edit' | 'link' | 'contact' | 'close' | 'reopen' | 'unlink';

// The actions a row offers (the state machine itself is enforced by the
// server; see the movement detection spec, section 7.6).
export const availableActions = (row: MatchRow): RowActionName[] => {
  if (row.kind === 'not_detected' || row.kind === 'superseded') {
    return [];
  }
  if (row.kind === 'matched') {
    // Tow plane rows are daily aggregates: the operator edits the movement.
    if (row.towPlane) {
      return editTargetOf(row) ? ['edit'] : [];
    }
    return detectionIdsOf(row).length > 0 ? ['unlink'] : [];
  }
  if (detectionIdsOf(row).length === 0) {
    return [];
  }
  if (row.status === 'done') {
    return ['reopen'];
  }
  if (row.status !== 'open' && row.status !== 'in_clarification') {
    return [];
  }
  const list: RowActionName[] = [];
  if (row.kind === 'missing' && row.prefill) {
    list.push('record');
  }
  if (row.kind === 'count_differs' && editTargetOf(row)) {
    list.push('edit');
  }
  // Tow plane rows count all movements of the registration; linking single
  // detections to one movement does not apply to them.
  if (!row.towPlane) {
    list.push('link');
  }
  list.push('contact', 'close');
  return list;
};

const Buttons = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 0.25em 0.5em;
  margin-top: 0.4em;
`;

const MenuWrapper = styled.div`
  position: relative;
  display: inline-block;
`;

const MenuToggle = styled.button`
  border: none;
  background: none;
  cursor: pointer;
  color: #666;
  padding: 0.2em;

  &:disabled {
    cursor: default;
    opacity: 0.5;
  }
`;

const Menu = styled.div`
  position: absolute;
  right: 0;
  z-index: 10;
  background-color: #fff;
  border: 1px solid #ddd;
  box-shadow: 0 2px 4px rgba(0, 0, 0, .1);
  white-space: nowrap;
`;

export interface RowActionHandlers {
  onRecord: () => void;
  onEdit: () => void;
  onLink: () => void;
  onContact: () => void;
  onClose: () => void;
  onReopen: () => void;
  onUnlink: () => void;
}

interface RowActionsProps extends RowActionHandlers {
  row: MatchRow;
  pending: boolean;
}

const RowActions = (props: RowActionsProps) => {
  const {t} = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const {row, pending} = props;
  const actions = availableActions(row);

  if (actions.length === 0) {
    return null;
  }

  if (actions.length === 1 && actions[0] === 'unlink') {
    return (
      <MenuWrapper>
        <MenuToggle
          type="button"
          aria-label={t('operatorCheck.actions.more')}
          title={t('operatorCheck.actions.more')}
          aria-expanded={menuOpen}
          disabled={pending}
          onClick={() => setMenuOpen(!menuOpen)}
          data-cy="operator-check-more"
        >
          <MaterialIcon icon="more_vert"/>
        </MenuToggle>
        {menuOpen && (
          <Menu>
            <Button
              label={t('operatorCheck.actions.unlink')}
              icon="link_off"
              flat
              disabled={pending}
              loading={pending}
              onClick={() => {
                setMenuOpen(false);
                props.onUnlink();
              }}
              dataCy="operator-check-unlink"
            />
          </Menu>
        )}
      </MenuWrapper>
    );
  }

  const button = (name: RowActionName) => {
    const common = {disabled: pending, loading: pending, dataCy: `operator-check-${name}`};
    switch (name) {
      case 'record':
        return <Button key={name} label={t('operatorCheck.actions.record')} icon="add" primary onClick={props.onRecord} {...common}/>;
      case 'edit':
        return <Button key={name} label={t('operatorCheck.actions.edit')} icon="edit" onClick={props.onEdit} {...common}/>;
      case 'link':
        return <Button key={name} label={t('operatorCheck.actions.link')} icon="link" flat onClick={props.onLink} {...common}/>;
      case 'contact':
        return (
          <Button
            key={name}
            label={t(row.status === 'in_clarification' ? 'operatorCheck.actions.addNote' : 'operatorCheck.actions.contact')}
            icon="phone"
            flat
            onClick={props.onContact}
            {...common}
          />
        );
      case 'close':
        return <Button key={name} label={t('operatorCheck.actions.close')} icon="expand_more" flat onClick={props.onClose} {...common}/>;
      case 'reopen':
        return <Button key={name} label={t('operatorCheck.actions.reopen')} icon="undo" flat onClick={props.onReopen} {...common}/>;
      default:
        return null;
    }
  };

  return <Buttons>{actions.map(button)}</Buttons>;
};

export default RowActions;
