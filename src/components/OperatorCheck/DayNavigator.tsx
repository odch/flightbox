import React from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import Button from '../Button';
import DatePicker from '../DatePicker';
import dates from '../../util/dates';
import {addDays} from '../../modules/movementDetections/selectors';

const Wrapper = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5em;
  margin-bottom: 1em;
`;

const Picker = styled.div`
  min-width: 10em;
`;

interface DayNavigatorProps {
  date: string;
  onChange: (date: string) => void;
  // Local date of today, for tests (defaults to the current date).
  today?: string;
}

const DayNavigator = ({date, onChange, today}: DayNavigatorProps) => {
  const {t} = useTranslation();
  const currentDay = today || dates.localDate();

  return (
    <Wrapper>
      <Button
        label={t('operatorCheck.previousDay')}
        icon="chevron_left"
        neutral
        onClick={() => onChange(addDays(date, -1))}
        dataCy="operator-check-previous-day"
      />
      <Picker>
        <DatePicker
          value={date}
          onChange={({value}: {value: string | null}) => {
            if (value) {
              onChange(value);
            }
          }}
          dataCy="operator-check-date"
        />
      </Picker>
      <Button
        label={t('operatorCheck.nextDay')}
        icon="chevron_right"
        neutral
        disabled={date >= currentDay}
        onClick={() => onChange(addDays(date, 1))}
        dataCy="operator-check-next-day"
      />
    </Wrapper>
  );
};

export default DayNavigator;
