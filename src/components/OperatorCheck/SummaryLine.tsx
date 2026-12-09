import React from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import {MatchSummary} from '../../modules/movementDetections/types';

const Text = styled.p`
  font-weight: bold;
  margin: 0 0 1em 0;
`;

const count = (value: unknown): number => (typeof value === 'number' ? value : 0);

const SummaryLine = ({summary}: {summary: MatchSummary}) => {
  const {t} = useTranslation();
  const coverage = summary.coverage || {recorded: 0, withDetection: 0};
  return (
    <Text data-testid="operator-check-summary">
      {t('operatorCheck.summary', {
        detected: count(summary.detected),
        matched: count(summary.matched),
        missing: count(summary.missing),
        withDetection: count(coverage.withDetection),
        recorded: count(coverage.recorded),
      })}
    </Text>
  );
};

export default SummaryLine;
