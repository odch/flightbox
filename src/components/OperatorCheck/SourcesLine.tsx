import React from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import dates from '../../util/dates';
import {DayData, DetectionSource, SourceMeta} from '../../modules/movementDetections/types';

const List = styled.ul`
  list-style: none;
  margin: 0 0 0.75em 0;
  padding: 0;
  color: #666;
  font-size: 0.9em;
`;

const SOURCES: DetectionSource[] = ['adsb', 'ogn'];

const localTime = (iso: string): string | null => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : dates.isoUtcToLocal(new Date(ms).toISOString()).time;
};

// The end of a window that reaches the end of the day is stored as
// 23:59:59.999 local time and shown as 24:00.
const localEndTime = (iso: string): string | null => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return null;
  }
  const time = dates.isoUtcToLocal(new Date(ms + 1).toISOString()).time;
  return time === '00:00' ? '24:00' : localTime(iso);
};

export const coverageWindow = (meta: SourceMeta): {from: string; to: string} | null => {
  const coverage = meta.coverage;
  if (!coverage || !coverage.startAt || !coverage.endAt) {
    return null;
  }
  const from = localTime(coverage.startAt);
  const to = localEndTime(coverage.endAt);
  return from && to ? {from, to} : null;
};

const SourcesLine = ({sources}: {sources: DayData['sources']}) => {
  const {t} = useTranslation();

  const text = (source: DetectionSource): string => {
    const label = t(`operatorCheck.sources.${source}`);
    const meta = sources && sources[source];
    if (!meta) {
      return t('operatorCheck.sources.missing', {source: label});
    }
    if (typeof meta.purgedAt === 'number') {
      return t('operatorCheck.sources.purged', {source: label});
    }
    const window = coverageWindow(meta);
    return t('operatorCheck.sources.window', {
      source: label,
      count: typeof meta.count === 'number' ? meta.count : 0,
      from: window ? window.from : '',
      to: window ? window.to : '',
    });
  };

  return (
    <List data-testid="operator-check-sources">
      {SOURCES.map(source => <li key={source}>{text(source)}</li>)}
    </List>
  );
};

export default SourcesLine;
