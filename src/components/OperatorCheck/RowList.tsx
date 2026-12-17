import React from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import DetectionRow from './DetectionRow';
import {RowEntry} from './filterRows';
import {detectionIdsOf} from './labels';
import {actionKey} from '../../modules/movementDetections/actions';
import {PilotsEntry} from '../../modules/movementDetections/types';

const TableWrapper = styled.div`
  overflow-x: auto;
`;

const Table = styled.table`
  width: 100%;
  border-collapse: collapse;

  th, td {
    text-align: left;
    vertical-align: top;
    padding: 0.6em 0.75em 0.6em 0;
    border-bottom: 1px solid #eee;
  }

  th {
    font-weight: bold;
    white-space: nowrap;
  }

  tr:last-child td {
    border-bottom: none;
  }

  @media (max-width: 768px) {
    thead {
      display: none;
    }

    tbody {
      display: block;
    }
  }
`;

export interface RowCallbacks {
  onRecord: (rowId: string) => void;
  onEdit: (rowId: string) => void;
  onLink: (rowId: string) => void;
  onContact: (rowId: string) => void;
  onClose: (rowId: string) => void;
  onReopen: (rowId: string) => void;
  onUnlink: (rowId: string) => void;
  onLoadPilots: (registration: string) => void;
}

interface RowListProps extends RowCallbacks {
  entries: RowEntry[];
  pendingActions: Record<string, true>;
  pilots: Record<string, PilotsEntry>;
}

const RowList = ({entries, pendingActions, pilots, ...callbacks}: RowListProps) => {
  const {t} = useTranslation();
  return (
    <TableWrapper>
      <Table>
        <thead>
          <tr>
            <th>{t('operatorCheck.columns.kind')}</th>
            <th>{t('operatorCheck.columns.registration')}</th>
            <th>{t('operatorCheck.columns.aircraftType')}</th>
            <th>{t('operatorCheck.columns.time')}</th>
            <th>{t('operatorCheck.columns.runway')}</th>
            <th>{t('operatorCheck.columns.sector')}</th>
            <th>{t('operatorCheck.columns.source')}</th>
            <th>{t('operatorCheck.columns.status')}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(({id, row}) => {
            const ids = detectionIdsOf(row);
            return (
              <DetectionRow
                key={id}
                row={row}
                pending={ids.length > 0 && pendingActions[actionKey(ids)] === true}
                pilots={row.registration ? pilots[row.registration] : undefined}
                onLoadPilots={callbacks.onLoadPilots}
                onRecord={() => callbacks.onRecord(id)}
                onEdit={() => callbacks.onEdit(id)}
                onLink={() => callbacks.onLink(id)}
                onContact={() => callbacks.onContact(id)}
                onClose={() => callbacks.onClose(id)}
                onReopen={() => callbacks.onReopen(id)}
                onUnlink={() => callbacks.onUnlink(id)}
              />
            );
          })}
        </tbody>
      </Table>
    </TableWrapper>
  );
};

export default RowList;
