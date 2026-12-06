import React from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';
import VerticalHeaderLayout from '../VerticalHeaderLayout';
import JumpNavigation from '../JumpNavigation';
import H1 from '../H1';
import PprRequestList from '../../containers/PprReadOnlyRequestListContainer';

const Content = styled.div`
  padding: 2em;
`;

const Info = styled.p`
  margin: 0 0 1.5em;
  color: #666;
`;

// The list sets its groups in by 1rem for the box of the admin area; here
// they stand on the page like the movement list, aligned with the heading
const ListArea = styled.div`
  margin: 0 -1rem;
`;

// «Alle PPR-Anfragen»: all requests for the logins with read access (see
// canSeeAllPprRequests), in the list of the admin area but without answers
const PprAllRequestsPage = () => {
  const { t } = useTranslation();
  return (
    <VerticalHeaderLayout>
      <Content>
        <JumpNavigation/>
        <H1>{t('ppr.allRequests')}</H1>
        <Info>{t('ppr.readOnlyInfo')}</Info>
        <ListArea>
          <PprRequestList/>
        </ListArea>
      </Content>
    </VerticalHeaderLayout>
  );
};

export default PprAllRequestsPage;
