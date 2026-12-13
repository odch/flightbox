import React from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';

const Hint = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5em;
  margin-bottom: 1em;
  color: #666;
`;

const EditLink = styled.a`
  font-weight: bold;
  color: ${props => props.theme.colors.main};
  text-decoration: none;

  &:hover {
    text-decoration: underline;
  }
`;

interface CentralProfileHintProps {
  editUrl: string;
}

/** For a profile taken over from the pilot app: where to change it. */
const CentralProfileHint: React.FC<CentralProfileHintProps> = ({ editUrl }) => {
  const { t } = useTranslation();
  return (
    <Hint data-cy="central-profile-hint">
      <span>{t('profile.centralProfileHint')}</span>
      <EditLink href={editUrl} target="_blank" rel="noopener noreferrer" data-cy="central-profile-edit">
        {t('profile.centralProfileEdit')}
      </EditLink>
    </Hint>
  );
};

export default CentralProfileHint;
