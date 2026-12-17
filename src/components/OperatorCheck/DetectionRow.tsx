import React, {useState} from 'react';
import styled, {css} from 'styled-components';
import {useTranslation} from 'react-i18next';
import Button from '../Button';
import PilotHints from './PilotHints';
import RowActions, {RowActionHandlers} from './RowActions';
import {MatchRow, PilotsEntry} from '../../modules/movementDetections/types';
import {
  addressLabel,
  detectionIdsOf,
  kindLabelKey,
  movementTypeLabelKey,
  notExpectedLabelKey,
  reasonLabelKey,
  resolutionLabelKey,
  reviewedText,
  routeLabel,
  sourceLabelKey,
  statusLabelKey,
  Translate,
} from './labels';

export type RowAccent = 'amber' | 'blue' | 'none';

const ACCENT_COLORS: Record<RowAccent, string> = {
  amber: '#e0a000',
  blue: '#1e6fd9',
  none: 'transparent',
};

const Tr = styled.tr<{ $accent: RowAccent; $greyed: boolean; $muted: boolean }>`
  td:first-child {
    border-left: 4px solid ${props => ACCENT_COLORS[props.$accent]};
    padding-left: 0.5em;
  }

  ${props => props.$greyed && css`
    opacity: 0.6;
  `}

  ${props => props.$muted && css`
    color: #666;
  `}

  @media (max-width: 768px) {
    display: block;
    border-left: 4px solid ${props => ACCENT_COLORS[props.$accent]};
    border-bottom: 1px solid #eee;
    padding: 0.5em;

    td:first-child {
      border-left: none;
      padding-left: 0;
    }
  }
`;

const Td = styled.td`
  @media (max-width: 768px) {
    display: block;
    border: none !important;
    padding: 0.15em 0 !important;

    &[data-label]:not([data-label=''])::before {
      content: attr(data-label) ': ';
      font-weight: bold;
    }
  }
`;

const Mono = styled.span`
  font-family: monospace;
`;

const Line = styled.div`
  line-height: 1.3em;
`;

const Secondary = styled.div`
  color: #666;
  font-size: 0.9em;
  line-height: 1.3em;
  word-break: break-word;
`;

const Badge = styled.span`
  display: inline-block;
  margin-left: 0.5em;
  padding: 0 0.4em;
  border-radius: 3px;
  background-color: #eee;
  font-size: 0.85em;
`;

const isOpenStatus = (status: string) => status === 'open' || status === 'in_clarification';

export const rowAccent = (row: MatchRow): RowAccent => {
  if (row.kind === 'matched' || row.kind === 'not_detected' || row.kind === 'superseded') {
    return 'none';
  }
  if (row.status === 'in_clarification') {
    return 'blue';
  }
  if (row.status === 'open') {
    return 'amber';
  }
  return 'none';
};

const signed = (minutes: number) => (minutes > 0 ? `+${minutes}` : String(minutes));

const notExpectedText = (t: Translate, row: MatchRow) =>
  `${t(resolutionLabelKey('not_expected'))}: ${row.notExpectedReason ? t(notExpectedLabelKey(row.notExpectedReason)) : ''}`.trim();

interface ReviewInfoProps {
  t: Translate;
  row: MatchRow;
  status?: string;
  resolution?: string;
  reason?: string;
  note?: string;
  by?: {email?: string};
  at?: number;
  showStatus?: boolean;
}

const ReviewInfo = ({t, row, status, resolution, reason, note, by, at, showStatus}: ReviewInfoProps) => {
  const labels: string[] = [];
  if (showStatus && status) {
    labels.push(t(statusLabelKey(status)));
  }
  if (resolution === 'not_expected') {
    labels.push(notExpectedText(t, row));
  } else if (resolution && resolution !== 'auto') {
    labels.push(t(resolutionLabelKey(resolution)));
  }
  if (reason) {
    labels.push(t(reasonLabelKey(reason)));
  }
  const who = reviewedText(t, by, at);
  return (
    <>
      {labels.length > 0 && <Line>{labels.join(' · ')}</Line>}
      {note && <Secondary>{note}</Secondary>}
      {who && <Secondary>{who}</Secondary>}
    </>
  );
};

const MatchedInfo = ({t, row}: {t: Translate; row: MatchRow}) => {
  const movement = row.movement;
  const deviations = row.deviations || {};
  const hints: string[] = [];
  if (deviations.runway) {
    hints.push(t('operatorCheck.deviation.runway', deviations.runway));
  }
  if (deviations.route) {
    hints.push(t('operatorCheck.deviation.route', {
      recorded: routeLabel(deviations.route.recorded),
      detected: routeLabel(deviations.route.detected),
    }));
  }
  if (typeof deviations.timeDiffMin === 'number' && deviations.timeDiffMin !== 0) {
    hints.push(t('operatorCheck.deviation.time', {minutes: signed(deviations.timeDiffMin)}));
  }
  if (deviations.partial === 'takeoff') {
    hints.push(t('operatorCheck.deviation.partialTakeoff'));
  } else if (deviations.partial === 'landing') {
    hints.push(t('operatorCheck.deviation.partialLanding'));
  }
  const badge = row.resolution === 'linked'
    ? t('operatorCheck.row.manualLink')
    : row.resolution === 'recorded' ? t('operatorCheck.row.recorded') : null;
  return (
    <>
      <Line>
        {movement
          ? t('operatorCheck.row.matched', {time: movement.localTime, type: t(movementTypeLabelKey(movement.type))})
          : null}
        {badge && <Badge>{badge}</Badge>}
      </Line>
      {row.counts && (
        <Secondary>
          {t('operatorCheck.row.countDiffers', {
            recorded: row.counts.recordedLandings,
            detected: row.counts.detectedLandings,
          })}
        </Secondary>
      )}
      {hints.map(hint => <Secondary key={hint}>{hint}</Secondary>)}
    </>
  );
};

const OpenInfo = ({t, row}: {t: Translate; row: MatchRow}) => {
  const lines: string[] = [];
  // Missing and count_differs rows reopen when their linked movement is gone.
  if (row.linkLost) {
    lines.push(t('operatorCheck.row.linkLost'));
  }
  if (row.kind === 'missing' && !row.linkLost) {
    if (row.towPlane) {
      lines.push(t('operatorCheck.row.towMissing', {detected: row.counts ? row.counts.detectedLandings : 0}));
    } else {
      lines.push(t('operatorCheck.row.missing'));
    }
  } else if (row.kind === 'count_differs') {
    lines.push(t('operatorCheck.row.countDiffers', {
      recorded: row.counts ? row.counts.recordedLandings : 0,
      detected: row.counts ? row.counts.detectedLandings : 0,
    }));
  } else if (row.kind === 'not_expected') {
    lines.push(notExpectedText(t, row));
  }
  return (
    <>
      {lines.map(line => <Line key={line}>{line}</Line>)}
      {row.status === 'in_clarification' && (
        <ReviewInfo
          t={t}
          row={row}
          status={row.status}
          note={row.note}
          by={row.reviewedBy}
          at={row.reviewedAt}
          showStatus
        />
      )}
    </>
  );
};

const StatusInfo = ({t, row}: {t: Translate; row: MatchRow}) => {
  switch (row.kind) {
    case 'not_detected':
      return <Line>{t('operatorCheck.row.notDetected')}</Line>;
    case 'superseded': {
      const review = row.review;
      return (
        <>
          <Line>{t('operatorCheck.row.superseded')}</Line>
          {review && (
            <ReviewInfo
              t={t}
              row={row}
              status={review.status}
              resolution={review.resolution}
              reason={review.reason}
              note={review.note}
              by={review.updatedBy}
              at={review.updatedAt}
              showStatus
            />
          )}
        </>
      );
    }
    case 'matched':
      return <MatchedInfo t={t} row={row}/>;
    default:
      if (row.status === 'done') {
        return (
          <ReviewInfo
            t={t}
            row={row}
            resolution={row.resolution}
            reason={row.reason}
            note={row.note}
            by={row.reviewedBy}
            at={row.reviewedAt}
          />
        );
      }
      return <OpenInfo t={t} row={row}/>;
  }
};

interface DetectionRowProps extends RowActionHandlers {
  row: MatchRow;
  pending: boolean;
  pilots?: PilotsEntry;
  onLoadPilots: (registration: string) => void;
}

const DetectionRow = ({row, pending, pilots, onLoadPilots, ...handlers}: DetectionRowProps) => {
  const {t: translate} = useTranslation();
  const t = translate as unknown as Translate;
  const [showPilots, setShowPilots] = useState(false);

  const movement = row.movement;
  const greyed = row.kind === 'not_detected' || row.kind === 'superseded';
  const muted = row.status === 'done' && row.kind !== 'matched';
  const kindKey = kindLabelKey(row);
  const sourceKey = row.kind === 'not_detected' ? null : sourceLabelKey(row.sources);
  const registration = row.registration || (row.kind === 'not_detected' && movement ? movement.immatriculation : '');
  const address = registration ? null : addressLabel(row);
  const aircraftType = row.aircraftType || (movement && row.kind === 'not_detected' ? movement.aircraftType : '');
  const runway = row.runway || (movement && row.kind === 'not_detected' ? movement.runway : '');
  const sector = row.sector || (movement && row.kind === 'not_detected' ? movement.route : '');
  const canShowPilots = row.kind === 'missing' && isOpenStatus(row.status) && !!row.registration;
  const pilotsId = `operator-check-pilots-${detectionIdsOf(row)[0] || row.sortTime}`;

  const togglePilots = () => {
    if (!showPilots && row.registration && (!pilots || pilots.error)) {
      onLoadPilots(row.registration);
    }
    setShowPilots(!showPilots);
  };

  return (
    <Tr
      $accent={rowAccent(row)}
      $greyed={greyed}
      $muted={muted}
      data-testid="operator-check-row"
      data-kind={row.kind}
      data-greyed={greyed ? 'true' : undefined}
    >
      <Td data-label={t('operatorCheck.columns.kind')}>{kindKey ? t(kindKey) : ''}</Td>
      <Td data-label={t('operatorCheck.columns.registration')}>
        {registration || (address ? <Mono>{address}</Mono> : '')}
      </Td>
      <Td data-label={t('operatorCheck.columns.aircraftType')}>{aircraftType || ''}</Td>
      <Td data-label={t('operatorCheck.columns.time')}>{row.localTime || ''}</Td>
      <Td data-label={t('operatorCheck.columns.runway')}>{runway || ''}</Td>
      <Td data-label={t('operatorCheck.columns.sector')}>{routeLabel(sector)}</Td>
      <Td data-label={t('operatorCheck.columns.source')}>{sourceKey ? t(sourceKey) : ''}</Td>
      <Td data-label="">
        <StatusInfo t={t} row={row}/>
        {canShowPilots && (
          <>
            <Button
              label={t('operatorCheck.actions.pilots')}
              icon={showPilots ? 'expand_less' : 'person_search'}
              flat
              onClick={togglePilots}
              dataCy="operator-check-pilots"
              ariaExpanded={showPilots}
              ariaControls={pilotsId}
            />
            <div id={pilotsId}>{showPilots && <PilotHints entry={pilots}/>}</div>
          </>
        )}
        <RowActions row={row} pending={pending} {...handlers}/>
      </Td>
    </Tr>
  );
};

export default DetectionRow;
