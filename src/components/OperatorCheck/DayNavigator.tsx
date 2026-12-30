import React, {useState} from 'react';
import styled from 'styled-components';
import {format} from 'date-fns';
import {useTranslation} from 'react-i18next';
import Calendar from '../DatePicker/Calendar';
import MaterialIcon from '../MaterialIcon';
import ModalDialog from '../ModalDialog';
import dates from '../../util/dates';
import {addDays} from '../../modules/movementDetections/selectors';

// One control: the day, with an arrow on either side
const Wrapper = styled.div`
  display: inline-flex;
  max-width: 100%;
  margin-bottom: 1em;
  border: 1px solid #ddd;
  border-radius: 2px;
`;

const Segment = styled.button`
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  height: 42px;
  padding: 0 0.5em;
  border: none;
  background-color: #fff;
  color: ${props => props.theme.colors.main};
  font-size: 1em;
  cursor: pointer;

  &:hover:not(:disabled), &:focus-visible {
    background-color: #eee;
  }

  &:disabled {
    color: #ccc;
    cursor: default;
  }
`;

// As wide for every date, so that the arrows stay in place
const Day = styled(Segment)`
  min-width: 11.5em;
  gap: 0.5em;
  border: solid #ddd;
  border-width: 0 1px;
  color: #000;
  font-weight: bold;
  white-space: nowrap;
`;

// E.g. "Mo, 28.12.2026"
const dayLabel = (date: string, language: string): string => {
  const weekday = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'de-CH', {weekday: 'short', timeZone: 'UTC'})
    .format(new Date(`${date}T00:00:00Z`));
  return `${weekday}, ${dates.formatDate(date)}`;
};

interface DayNavigatorProps {
  date: string;
  onChange: (date: string) => void;
  // Local date of today, for tests (defaults to the current date).
  today?: string;
}

const DayNavigator = ({date, onChange, today}: DayNavigatorProps) => {
  const {t, i18n} = useTranslation();
  const [calendarOpen, setCalendarOpen] = useState(false);
  const currentDay = today || dates.localDate();

  return (
    <>
      <Wrapper>
        <Segment
          type="button"
          aria-label={t('operatorCheck.previousDay')}
          title={t('operatorCheck.previousDay')}
          onClick={() => onChange(addDays(date, -1))}
          data-cy="operator-check-previous-day"
        >
          <MaterialIcon icon="chevron_left"/>
        </Segment>
        <Day
          type="button"
          title={t('operatorCheck.chooseDay')}
          onClick={() => setCalendarOpen(true)}
          data-cy="operator-check-date"
        >
          <MaterialIcon icon="event" size={20}/>
          <span>{dayLabel(date, i18n.language)}</span>
        </Day>
        <Segment
          type="button"
          aria-label={t('operatorCheck.nextDay')}
          title={t('operatorCheck.nextDay')}
          disabled={date >= currentDay}
          onClick={() => onChange(addDays(date, 1))}
          data-cy="operator-check-next-day"
        >
          <MaterialIcon icon="chevron_right"/>
        </Segment>
      </Wrapper>
      {calendarOpen && (
        <ModalDialog
          content={
            <Calendar
              value={date}
              clearable={false}
              onSelect={(day: Date | null | undefined) => {
                setCalendarOpen(false);
                if (day) {
                  onChange(format(day, 'yyyy-MM-dd'));
                }
              }}
            />
          }
          onBlur={() => setCalendarOpen(false)}
          fullWidthThreshold={0}
        />
      )}
    </>
  );
};

export default DayNavigator;
