import React from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import SingleSelect from '../SingleSelect';
import {RowFilter} from '../../modules/movementDetections/types';
import {FilterCounts} from './filterRows';

const Wrapper = styled.div`
  margin-bottom: 1em;
`;

const FILTER_LABEL_KEYS: Record<RowFilter, string> = {
  open: 'operatorCheck.filter.open',
  in_clarification: 'operatorCheck.filter.inClarification',
  done: 'operatorCheck.filter.done',
  matching: 'operatorCheck.filter.matching',
  all: 'operatorCheck.filter.all',
};

interface FilterBarProps {
  filter: RowFilter;
  counts: FilterCounts;
  onChange: (filter: RowFilter) => void;
}

const FilterBar = ({filter, counts, onChange}: FilterBarProps) => {
  const {t} = useTranslation();
  const items = (Object.keys(FILTER_LABEL_KEYS) as RowFilter[]).map(value => ({
    value,
    label: value === 'all'
      ? t(FILTER_LABEL_KEYS[value])
      : t('operatorCheck.filter.withCount', {label: t(FILTER_LABEL_KEYS[value]), count: counts[value]}),
  }));

  return (
    <Wrapper>
      <SingleSelect
        items={items}
        value={filter}
        onChange={e => onChange(e.target.value as RowFilter)}
        dataCy="operator-check-filter"
      />
    </Wrapper>
  );
};

export default FilterBar;
