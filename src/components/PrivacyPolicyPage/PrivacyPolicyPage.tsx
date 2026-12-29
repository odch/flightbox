import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';
import VerticalHeaderLayout from '../VerticalHeaderLayout';
import Centered from '../Centered';
import MaterialIcon from '../MaterialIcon';
import PrivacyPolicy, { privacyPolicyFacts } from '../PrivacyPolicy';
import type { PrivacyPolicyState } from '../../modules/settings/privacyPolicy/reducer';

const Content = styled.div`
  padding: 2em;
  display: flex;
  justify-content: center;
`;

const PolicyLink = styled.a`
  color: inherit;
  text-decoration: underline;
`;

const Notice = styled.p`
  color: #666;
  margin-bottom: 1.5em;
`;

interface PrivacyPolicyPageProps {
  visible: PrivacyPolicyState['visible'];
  // The link of the aerodrome, its own policy or this page
  privacyPolicyUrl: string | null;
  loadPrivacyPolicy: () => void;
}

const isWebAddress = (url: string | null): url is string => !!url && /^https?:\/\//.test(url);

/** The privacy policy built by Flightbox, public (#/privacy) */
const PrivacyPolicyPage = ({ visible, privacyPolicyUrl, loadPrivacyPolicy }: PrivacyPolicyPageProps) => {
  const { t, i18n } = useTranslation();

  useEffect(() => {
    loadPrivacyPolicy();
  }, [loadPrivacyPolicy]);

  if (!visible.loaded && !visible.loadFailed) {
    return <Centered><MaterialIcon icon="sync" rotate="left"/> {t('common.loading')}</Centered>;
  }

  const { policy } = visible;

  const content = () => {
    if (visible.loadFailed) {
      return <p role="alert">{t('privacyPolicy.loadFailed')}</p>;
    }
    if (policy === null) {
      // e.g. an old link, after the aerodrome chose its own policy
      return isWebAddress(privacyPolicyUrl)
        ? <p><PolicyLink href={privacyPolicyUrl}>{t('privacyPolicy.elsewhere')}</PolicyLink></p>
        : <p>{t('privacyPolicy.notPublished')}</p>;
    }
    const { retention, publishedAt, ...details } = policy;
    return (
      <div>
        {i18n.language !== 'de' && <Notice>{t('privacyPolicy.germanOnly')}</Notice>}
        <PrivacyPolicy
          details={details}
          facts={privacyPolicyFacts()}
          retention={retention}
          publishedAt={publishedAt}
        />
      </div>
    );
  };

  return (
    <VerticalHeaderLayout>
      <Content>{content()}</Content>
    </VerticalHeaderLayout>
  );
};

export default PrivacyPolicyPage;
