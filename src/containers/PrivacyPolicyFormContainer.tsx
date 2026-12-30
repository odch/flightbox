import {connect} from 'react-redux';
import {setPrivacyPolicyUrl} from '../modules/settings/privacyPolicyUrl';
import {loadPrivacyPolicyDetails, publishPrivacyPolicy} from '../modules/settings/privacyPolicy';
import PrivacyPolicyForm from '../components/PrivacyPolicyForm';
import {privacyPolicyFacts} from '../components/PrivacyPolicy';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => ({
  privacyPolicy: state.settings.privacyPolicy,
  privacyPolicyUrl: state.settings.privacyPolicyUrl,
  retention: {
    movements: state.settings.movementRetentionDays.days,
    messages: state.settings.messageRetentionDays.days,
    ppr: state.ppr.settings.retentionDays,
  },
  facts: privacyPolicyFacts(),
  customsAvailable: state.customs.available,
  customsSyncStatus: state.settings.customsSyncStatus.statuses.privacyPolicyUrl,
});

const mapActionCreators = {
  loadPrivacyPolicyDetails,
  publishPrivacyPolicy,
  setPrivacyPolicyUrl,
};

export default connect(mapStateToProps, mapActionCreators)(PrivacyPolicyForm);
