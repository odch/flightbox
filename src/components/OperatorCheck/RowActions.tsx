import React, {useEffect, useRef, useState} from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import Button from './CompactButton';
import MaterialIcon from '../MaterialIcon';
import {MatchRow} from '../../modules/movementDetections/types';
import {editTargetOf} from '../../modules/movementDetections/selectors';
import {detectionIdsOf} from './labels';
import {CARDS} from './cardLayout';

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

// The action shown as a button; all others are in the menu.
const PRIMARY_ACTIONS: RowActionName[] = ['record', 'edit'];

const Wrapper = styled.div`
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.25em;

  ${CARDS} {
    position: relative;
    justify-content: flex-start;
  }
`;

const MenuWrapper = styled.div`
  position: relative;

  /* The menu of a card starts at the card, not at the toggle, so that it
     fits on small screens */
  ${CARDS} {
    position: static;
  }
`;

const MenuToggle = styled.button`
  border: none;
  background: none;
  cursor: pointer;
  color: #666;
  padding: 4px;
  border-radius: 2px;

  &:hover:not(:disabled), &[aria-expanded='true'] {
    background-color: #eee;
  }

  &:disabled {
    cursor: default;
    opacity: 0.5;
  }

  @media (max-width: 768px) {
    padding: 9px;
  }
`;

const Menu = styled.div`
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  background-color: #fff;
  border: 1px solid #ddd;
  box-shadow: 0 2px 6px rgba(0, 0, 0, .2);

  > button {
    padding: 2px 6px;
    text-align: left;
  }

  > button:hover {
    background-color: ${props => props.theme.colors.background};
  }

  ${CARDS} {
    right: auto;
    left: 0;
  }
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
  // The recent pilots of the row, for a row that can show them
  pilots?: {shown: boolean; id: string; onToggle: () => void};
}

const RowActions = (props: RowActionsProps) => {
  const {t} = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const {row, pending, pilots} = props;
  const actions = availableActions(row);

  useEffect(() => {
    if (!menuOpen) {
      return undefined;
    }
    const onMouseDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const primary = actions.find(name => PRIMARY_ACTIONS.includes(name));
  const others = actions.filter(name => name !== primary);

  if (actions.length === 0 && !pilots) {
    return null;
  }

  const inMenu = (onClick: () => void) => () => {
    setMenuOpen(false);
    onClick();
  };

  const button = (name: RowActionName) => {
    const common = {disabled: pending, dataCy: `operator-check-${name}`};
    switch (name) {
      case 'record':
        return <Button key={name} label={t('operatorCheck.actions.record')} icon="add" primary loading={pending} onClick={props.onRecord} {...common}/>;
      case 'edit':
        return <Button key={name} label={t('operatorCheck.actions.edit')} icon="edit" loading={pending} onClick={props.onEdit} {...common}/>;
      case 'link':
        return <Button key={name} label={t('operatorCheck.actions.link')} icon="link" flat onClick={inMenu(props.onLink)} {...common}/>;
      case 'contact':
        return (
          <Button
            key={name}
            label={t(row.status === 'in_clarification' ? 'operatorCheck.actions.addNote' : 'operatorCheck.actions.contact')}
            icon="phone"
            flat
            onClick={inMenu(props.onContact)}
            {...common}
          />
        );
      case 'close':
        return <Button key={name} label={t('operatorCheck.actions.close')} icon="done" flat onClick={inMenu(props.onClose)} {...common}/>;
      case 'reopen':
        return <Button key={name} label={t('operatorCheck.actions.reopen')} icon="undo" flat onClick={inMenu(props.onReopen)} {...common}/>;
      case 'unlink':
        return <Button key={name} label={t('operatorCheck.actions.unlink')} icon="close" flat onClick={inMenu(props.onUnlink)} {...common}/>;
      default:
        return null;
    }
  };

  return (
    <Wrapper>
      {primary && button(primary)}
      {(others.length > 0 || pilots) && (
        <MenuWrapper ref={menuRef}>
          <MenuToggle
            ref={toggleRef}
            type="button"
            aria-label={t('operatorCheck.actions.more')}
            title={t('operatorCheck.actions.more')}
            aria-expanded={menuOpen}
            disabled={pending}
            onClick={() => setMenuOpen(!menuOpen)}
            data-cy="operator-check-more"
          >
            {pending && !primary ? <MaterialIcon icon="sync" rotate="left"/> : <MaterialIcon icon="more_vert"/>}
          </MenuToggle>
          {menuOpen && !pending && (
            <Menu>
              {pilots && (
                <Button
                  label={t('operatorCheck.actions.pilots')}
                  icon={pilots.shown ? 'expand_less' : 'people'}
                  flat
                  onClick={inMenu(pilots.onToggle)}
                  dataCy="operator-check-pilots"
                  ariaExpanded={pilots.shown}
                  ariaControls={pilots.id}
                />
              )}
              {others.map(button)}
            </Menu>
          )}
        </MenuWrapper>
      )}
    </Wrapper>
  );
};

export default RowActions;
