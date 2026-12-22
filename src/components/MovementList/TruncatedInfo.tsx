import React from 'react';
import styled from 'styled-components';
import { useTranslation } from 'react-i18next';

const Wrapper = styled.div`
  text-align: center;
  margin-bottom: 1em;
  color: ${props => props.theme.colors.danger}
`;

// The admin date filter's period holds more movements than one answer of
// the list API: only the newest are shown.
const TruncatedInfo = () => {
  const { t } = useTranslation();
  return <Wrapper>{t('movement.listTruncated')}</Wrapper>;
};

export default TruncatedInfo;
