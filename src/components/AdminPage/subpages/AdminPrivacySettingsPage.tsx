import React from 'react';
import PrivacySettingsForm from '../../../containers/PrivacySettingsFormContainer';
import PrivacyPolicyForm from '../../../containers/PrivacyPolicyFormContainer';

// The privacy settings and the retention of PPR requests are enabled per
// aerodrome (privacySettings, ppr in projects/<name>.json)
const AdminPrivacySettingsPage = () => {
  return (
    <>
      <PrivacySettingsForm
        privacyEnabled={__CONF__.privacySettings === true}
        pprEnabled={__CONF__.ppr === true}
      />
      {__CONF__.privacySettings === true && <PrivacyPolicyForm/>}
    </>
  );
};

export default AdminPrivacySettingsPage;
