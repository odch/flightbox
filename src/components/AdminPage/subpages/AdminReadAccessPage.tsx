import React from 'react';
import LabeledBox from '../../LabeledBox';
import DescriptionText from '../DescriptionText';
import ReadAccessEmailList from '../../../containers/ReadAccessEmailListContainer';
import { pprEnabled } from '../../../modules/ppr/access';
import { useTranslation } from 'react-i18next';

const AdminReadAccessPage = () => {
  const { t } = useTranslation();
  return (
    <LabeledBox label={t('adminReadAccess.title')}>
      <DescriptionText>
        {t('adminReadAccess.description')}
        {/* «Alle PPR-Anfragen» on the start page */}
        {pprEnabled() && ` ${t('adminReadAccess.pprDescription')}`}
      </DescriptionText>
      <ReadAccessEmailList/>
    </LabeledBox>
  );
};

export default AdminReadAccessPage;
