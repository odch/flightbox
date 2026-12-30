import React from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import dates from '../../util/dates';
import {DayData, DetectionSource, SourceMeta} from '../../modules/movementDetections/types';

const Warning = styled.p`
  margin: 0 0 1em 0;
  padding: 0.75em;
  border-left: 4px solid #e0a000;
  background-color: #fdf6e3;
  line-height: 1.35em;
`;

const Windows = styled.p`
  margin: 1.5em 0 0 0;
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

const isPurged = (meta: SourceMeta) => typeof meta.purgedAt === 'number';

type Sources = DayData['sources'];

export const hasSourceData = (sources: Sources): boolean =>
  SOURCES.some(source => !!sources && !!sources[source] && !isPurged(sources[source]!));

// Says which sources are not in the comparison: without them, "nothing to
// check" does not mean that nothing is missing.
export const SourceWarnings = ({sources}: {sources: Sources}) => {
  const {t} = useTranslation();
  return (
    <>
      {SOURCES.map(source => {
        const meta = sources && sources[source];
        if (meta && !isPurged(meta)) {
          return null;
        }
        return (
          <Warning key={source} role="status" data-testid="operator-check-source-warning">
            {t(meta ? 'operatorCheck.sources.purged' : 'operatorCheck.sources.missing', {
              source: t(`operatorCheck.sources.${source}`),
            })}
          </Warning>
        );
      })}
    </>
  );
};

// The part of the day each source covers
export const SourceWindows = ({sources}: {sources: Sources}) => {
  const {t} = useTranslation();
  const windows = SOURCES.flatMap(source => {
    const meta = sources && sources[source];
    const window = meta && !isPurged(meta) ? coverageWindow(meta) : null;
    return window ? [`${t(`operatorCheck.sources.${source}`)} ${window.from}–${window.to}`] : [];
  });
  return windows.length > 0
    ? <Windows data-testid="operator-check-sources">{t('operatorCheck.sources.windows', {windows: windows.join(' · ')})}</Windows>
    : null;
};
