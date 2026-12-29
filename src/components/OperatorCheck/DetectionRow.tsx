import React, {useState} from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import PilotHints from './PilotHints';
import RowActions, {RowActionHandlers} from './RowActions';
import {CARDS} from './cardLayout';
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

const Tr = styled.tr`
  ${CARDS} {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(14em, 100%), 1fr));
    column-gap: 1em;
    border-bottom: 1px solid #eee;
    padding: 0.5em 0;

    &:last-child {
      border-bottom: none;
    }
  }
`;

const Td = styled.td`
  ${CARDS} {
    display: block;
    border: none !important;
    padding: 0.15em 0 !important;

    &:empty {
      display: none;
    }

    &[data-label]:not([data-label=''])::before {
      content: attr(data-label) ': ';
      font-weight: bold;
    }
  }
`;

// The whole width of a card
const ActionsTd = styled(Td)`
  && {
    padding-top: 0.35em;
    padding-right: 0;
  }

  ${CARDS} {
    grid-column: 1 / -1;
  }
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

// Below the registration, on a card beside it
const AircraftType = styled(Secondary)`
  ${CARDS} {
    display: inline;
    margin-left: 0.5em;
  }
`;

const isOpenStatus = (status: string) => status === 'open' || status === 'in_clarification';

const notExpectedText = (t: Translate, row: MatchRow) =>
  row.notExpectedReason ? t(notExpectedLabelKey(row.notExpectedReason)) : t(resolutionLabelKey('not_expected'));

// What is missing in Flightbox or differs from it
const Marked = styled.span`
  color: #a06a00;
  font-weight: bold;
`;

const NoWrap = styled.span`
  white-space: nowrap;
`;

// In minutes. Recorded times are often rounded: up to 5 minutes are not marked.
const MARKED_TIME_DIFFERENCE = 6;

const Value = ({children, differs}: {children: React.ReactNode; differs?: boolean}) =>
  differs ? <Marked>{children}</Marked> : <>{children}</>;

// The separator stays with the part before it when the line wraps
const joined = (parts: React.ReactNode[]) => {
  const shown = parts.filter(Boolean);
  return shown.map((part, index) => <React.Fragment key={index}>{part}{index < shown.length - 1 && '\u00a0· '}</React.Fragment>);
};

const Landings = ({t, row, count}: {t: Translate; row: MatchRow; count: number}) => (
  <NoWrap>
    <Value differs={row.kind === 'count_differs'}>{t('operatorCheck.row.landings', {count})}</Value>
  </NoWrap>
);

const DetectedSide = ({t, row}: {t: Translate; row: MatchRow}) => {
  if (row.kind === 'not_detected') {
    return <Secondary>{t('operatorCheck.row.notDetected')}</Secondary>;
  }
  const kindKey = kindLabelKey(row);
  const sourceKey = sourceLabelKey(row.sources);
  const deviations = row.deviations || {};
  return (
    <>
      <Line>
        {joined([
          kindKey && t(kindKey),
          row.counts && <Landings t={t} row={row} count={row.counts.detectedLandings}/>,
        ])}
      </Line>
      <Line>
        {joined([
          row.runway && <Value differs={!!deviations.runway}>{t('operatorCheck.row.runway', {runway: row.runway})}</Value>,
          row.sector && <Value differs={!!deviations.route}>{routeLabel(row.sector)}</Value>,
        ])}
      </Line>
      {sourceKey && <Secondary>{t(sourceKey)}</Secondary>}
      {row.kind === 'superseded' && <Secondary>{t('operatorCheck.row.superseded')}</Secondary>}
    </>
  );
};

// Why a row needs no entry, or what was decided before its detection
// disappeared (superseded)
const reviewLabels = (t: Translate, row: MatchRow): string[] => {
  const review = row.kind === 'superseded' ? row.review : row;
  if (!review || (row.kind !== 'superseded' && row.status !== 'done')) {
    return [];
  }
  const labels: string[] = [];
  if (row.kind === 'superseded') {
    labels.push(t(statusLabelKey(review.status)));
  }
  if (review.resolution === 'not_expected') {
    labels.push(notExpectedText(t, row));
  } else if (review.resolution) {
    labels.push(t(resolutionLabelKey(review.resolution)));
  }
  if (review.reason) {
    labels.push(t(reasonLabelKey(review.reason)));
  }
  return labels;
};

const isMissing = (row: MatchRow) => row.kind === 'missing' || row.kind === 'not_expected';

const RecordedMovement = ({t, row}: {t: Translate; row: MatchRow}) => {
  const {movement, counts} = row;
  const deviations = row.deviations || {};
  const landings = counts && !isMissing(row) && <Landings t={t} row={row} count={counts.recordedLandings}/>;
  // A tow plane row stands for all movements of the day
  if (!movement) {
    return landings ? <Line>{landings}</Line> : null;
  }
  return (
    <>
      <Line>
        {joined([
          <Value differs={Math.abs(deviations.timeDiffMin || 0) >= MARKED_TIME_DIFFERENCE}>{movement.localTime}</Value>,
          t(movementTypeLabelKey(movement.type)),
          landings,
        ])}
      </Line>
      <Line>
        {joined([
          movement.runway && <Value differs={!!deviations.runway}>{t('operatorCheck.row.runway', {runway: movement.runway})}</Value>,
          movement.route && <Value differs={!!deviations.route}>{routeLabel(movement.route)}</Value>,
        ])}
      </Line>
      {deviations.partial && (
        <Line>
          <Marked>
            {t(deviations.partial === 'takeoff'
              ? 'operatorCheck.deviation.partialTakeoff'
              : 'operatorCheck.deviation.partialLanding')}
          </Marked>
        </Line>
      )}
      {row.resolution === 'linked' && <Secondary>{t('operatorCheck.row.manualLink')}</Secondary>}
    </>
  );
};

const FlightboxSide = ({t, row}: {t: Translate; row: MatchRow}) => {
  const review = row.kind === 'superseded' ? row.review : undefined;
  const labels = reviewLabels(t, row);
  const missing = isMissing(row) && isOpenStatus(row.status) && !row.linkLost;
  const note = review ? review.note : row.note;
  const who = review
    ? reviewedText(t, review.updatedBy, review.updatedAt)
    : reviewedText(t, row.reviewedBy, row.reviewedAt);
  return (
    <>
      {row.linkLost && <Line>{t('operatorCheck.row.linkLost')}</Line>}
      {missing && <Line><Marked>{t('operatorCheck.row.missing')}</Marked></Line>}
      {missing && row.kind === 'not_expected' && <Secondary>{notExpectedText(t, row)}</Secondary>}
      <RecordedMovement t={t} row={row}/>
      {labels.length > 0 && <Line>{labels.join(' · ')}</Line>}
      {note && <Secondary>{note}</Secondary>}
      {who && <Secondary>{who}</Secondary>}
    </>
  );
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
  const registration = row.registration || (row.kind === 'not_detected' && movement ? movement.immatriculation : '');
  const address = registration ? null : addressLabel(row);
  const aircraftType = row.aircraftType || (movement && row.kind === 'not_detected' ? movement.aircraftType : '');
  const canShowPilots = row.kind === 'missing' && isOpenStatus(row.status) && !!row.registration;
  const pilotsId = `operator-check-pilots-${detectionIdsOf(row)[0] || row.sortTime}`;

  const togglePilots = () => {
    if (!showPilots && row.registration && (!pilots || pilots.error)) {
      onLoadPilots(row.registration);
    }
    setShowPilots(!showPilots);
  };

  return (
    <Tr data-testid="operator-check-row" data-kind={row.kind}>
      <Td data-label={t('operatorCheck.columns.time')}>{row.localTime || ''}</Td>
      <Td data-label={t('operatorCheck.columns.aircraft')}>
        {registration || t('operatorCheck.row.unknownAircraft')}
        {(aircraftType || address) && <AircraftType>{aircraftType || address}</AircraftType>}
      </Td>
      <Td data-label={t('operatorCheck.columns.detected')}><DetectedSide t={t} row={row}/></Td>
      <Td data-label={t('operatorCheck.columns.flightbox')}>
        <FlightboxSide t={t} row={row}/>
        {canShowPilots && <div id={pilotsId}>{showPilots && <PilotHints entry={pilots}/>}</div>}
      </Td>
      <ActionsTd data-label="">
        <RowActions
          row={row}
          pending={pending}
          pilots={canShowPilots ? {shown: showPilots, id: pilotsId, onToggle: togglePilots} : undefined}
          {...handlers}
        />
      </ActionsTd>
    </Tr>
  );
};

export default DetectionRow;
