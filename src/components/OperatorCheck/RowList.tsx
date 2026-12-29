import React from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import DetectionRow from './DetectionRow';
import {CARDS} from './cardLayout';
import {RowEntry} from './sections';
import {detectionIdsOf} from './labels';
import {actionKey} from '../../modules/movementDetections/actions';
import {PilotsEntry} from '../../modules/movementDetections/types';

const Table = styled.table`
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;

  th, td {
    text-align: left;
    vertical-align: top;
    padding: 0.6em 0.75em 0.6em 0;
    line-height: 1.3em;
    border-bottom: 1px solid #eee;
  }

  /* The same widths in every section, so that the columns line up */
  th:nth-child(1) { width: 4em; }
  th:nth-child(2) { width: 15%; }
  th:nth-child(3) { width: 27%; }
  th:last-child { width: 170px; }

  th {
    color: #666;
    font-size: 0.9em;
    font-weight: normal;
    white-space: nowrap;
  }

  tr:last-child td {
    border-bottom: none;
  }

  ${CARDS} {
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
    <Table>
      <thead>
        <tr>
          <th>{t('operatorCheck.columns.time')}</th>
          <th>{t('operatorCheck.columns.aircraft')}</th>
          <th>{t('operatorCheck.columns.detected')}</th>
          <th>{t('operatorCheck.columns.flightbox')}</th>
          <th aria-label={t('operatorCheck.columns.actions')}/>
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
  );
};

export default RowList;
