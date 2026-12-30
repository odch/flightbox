import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';
import LabeledBox from '../LabeledBox';
import SingleSelect from '../SingleSelect';
import CustomsSyncStatus from '../CustomsSyncStatus';
import type { PrivacyPolicyFacts } from '../PrivacyPolicy/facts';
import type { CustomsSyncStatus as SyncStatus } from '../../modules/settings/customsSyncStatus';
import type { PrivacyPolicyState } from '../../modules/settings/privacyPolicy/reducer';
import type { PrivacyPolicyDetails, RetentionPeriods } from '../../modules/settings/privacyPolicy/types';
import GeneratedPolicyForm from './GeneratedPolicyForm';
import OwnPolicyForm from './OwnPolicyForm';
import { isWebAddress } from './validatePrivacyPolicy';

const Status = styled.div`
  margin-bottom: 1.5em;
  padding: 0.75em 1em;
  border-left: 3px solid ${props => props.theme.colors.main};
  background-color: ${props => props.theme.colors.background};
  line-height: 1.4;

  a {
    overflow-wrap: anywhere;
  }
`;

const Warning = styled.p`
  color: ${props => props.theme.colors.danger};
`;

const Choice = styled.div`
  margin-bottom: 1.5em;
`;

type Source = 'flightbox' | 'own';

export interface PrivacyPolicyFormProps {
  privacyPolicy: PrivacyPolicyState;
  privacyPolicyUrl: { url: string | null; saving: boolean };
  // As stored, not as typed in the form next to this one
  retention: RetentionPeriods;
  facts: PrivacyPolicyFacts;
  customsAvailable?: boolean;
  // Of the last push of the link to the customs app, if there was one
  customsSyncStatus?: SyncStatus;
  loadPrivacyPolicyDetails: () => void;
  publishPrivacyPolicy: (details: PrivacyPolicyDetails) => void;
  setPrivacyPolicyUrl: (url: string | null) => void;
}

/**
 * Which privacy policy the login page and the footer link: the one
 * Flightbox builds, or the aerodrome's own.
 */
const PrivacyPolicyForm = (props: PrivacyPolicyFormProps) => {
  const { t } = useTranslation();
  const { privacyPolicy, privacyPolicyUrl: { url }, retention, facts, loadPrivacyPolicyDetails } = props;
  const { details } = privacyPolicy;
  const [chosen, setChosen] = useState<Source | null>(null);

  // Each time the tab opens, so the form starts from the stored entries
  useEffect(() => {
    loadPrivacyPolicyDetails();
  }, [loadPrivacyPolicyDetails]);

  const linked: Source | null = useMemo(() => {
    if (!url || !isWebAddress(url)) {
      return null;
    }
    return url === details.url ? 'flightbox' : 'own';
  }, [url, details.url]);

  if (details.loadFailed) {
    return (
      <LabeledBox label={t('privacyPolicy.title')}>
        <Warning role="alert">{t('privacyPolicy.loadFailed')}</Warning>
      </LabeledBox>
    );
  }
  if (!details.loaded) {
    return null;
  }

  const source = chosen || linked || 'flightbox';

  // Without them nothing is deleted, whoever wrote the policy
  const retentionMissing = retention.movements === null
    || retention.messages === null
    || (facts.ppr && retention.ppr === null);

  const link = url && (
    <a href={url} target="_blank" rel="noopener noreferrer" data-cy="privacy-policy-current">
      {linked === 'flightbox' ? t('privacyPolicy.openPage') : url}
    </a>
  );

  return (
    <LabeledBox label={t('privacyPolicy.title')}>
      <Status data-cy="privacy-policy-status">
        {linked === null && <p>{t('privacyPolicy.status.none')}</p>}
        {linked === 'own' && <p>{t('privacyPolicy.status.own')} {link}</p>}
        {linked === 'flightbox' && <p>{t('privacyPolicy.status.flightbox')} {link}</p>}
      </Status>

      {/* Only a failure needs the admin */}
      {props.customsSyncStatus?.status === 'error' && <CustomsSyncStatus status={props.customsSyncStatus}/>}

      <Choice>
        <SingleSelect
          items={(['flightbox', 'own'] as const).map(value => ({
            value,
            label: t(`privacyPolicy.source.${value}`),
            description: t(`privacyPolicy.source.${value}Description`),
          }))}
          value={source}
          onChange={e => setChosen(e.target.value as Source)}
          orientation="vertical"
          dataCy="privacyPolicySource"
        />
      </Choice>

      {source === 'flightbox' ? (
        <GeneratedPolicyForm
          privacyPolicy={privacyPolicy}
          linked={linked === 'flightbox'}
          retention={retention}
          retentionMissing={retentionMissing}
          facts={facts}
          customsAvailable={props.customsAvailable === true}
          publishPrivacyPolicy={props.publishPrivacyPolicy}
        />
      ) : (
        <OwnPolicyForm
          url={linked === 'own' ? url : null}
          saving={props.privacyPolicyUrl.saving}
          retentionMissing={retentionMissing}
          setPrivacyPolicyUrl={props.setPrivacyPolicyUrl}
        />
      )}
    </LabeledBox>
  );
};

export default PrivacyPolicyForm;
