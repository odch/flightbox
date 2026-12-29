import React from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import dates from '../../util/dates';
import {PilotHint, PilotsEntry} from '../../modules/movementDetections/types';

const Wrapper = styled.div`
  margin: 0.4em 0;
  font-size: 0.9em;
`;

const List = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;
`;

const Muted = styled.div`
  color: #666;
`;

const ErrorText = styled.div`
  color: ${props => props.theme.colors.danger};
`;

const nameOf = (hint: PilotHint) =>
  [hint.firstname, hint.lastname].filter(Boolean).join(' ');

// Names and emails of the most recent movements with the registration
// (admin only). Phone numbers are never loaded nor shown.
const PilotHints = ({entry}: {entry: PilotsEntry | undefined}) => {
  const {t} = useTranslation();

  if (!entry || entry.loading) {
    return <Wrapper><Muted>{t('operatorCheck.pilots.loading')}</Muted></Wrapper>;
  }
  if (entry.error) {
    return <Wrapper><ErrorText role="alert">{t('operatorCheck.pilots.error')}</ErrorText></Wrapper>;
  }
  const hints = entry.data || [];
  if (hints.length === 0) {
    return <Wrapper><Muted>{t('operatorCheck.pilots.none')}</Muted></Wrapper>;
  }
  return (
    <Wrapper>
      <List data-testid="operator-check-pilots">
        {hints.map((hint, index) => {
          const params = {
            name: nameOf(hint) || hint.email || '',
            email: hint.email,
            date: dates.formatDate(hint.lastDate),
          };
          return (
            <li key={index}>
              {hint.email && nameOf(hint)
                ? t('operatorCheck.pilots.entry', params)
                : t('operatorCheck.pilots.entryNoEmail', params)}
            </li>
          );
        })}
      </List>
    </Wrapper>
  );
};

export default PilotHints;
