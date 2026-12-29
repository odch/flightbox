import {connect} from 'react-redux';
import {setPrivacyPolicyUrl} from '../modules/settings/privacyPolicyUrl';
import {setMovementRetentionDays} from '../modules/settings/movementRetentionDays';
import {setMessageRetentionDays} from '../modules/settings/messageRetentionDays';
import {loadPprSettings, savePprSettings} from '../modules/ppr';
import PrivacySettingsForm from '../components/PrivacySettingsForm';
import {privacyPolicyFacts} from '../components/PrivacyPolicy/facts';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => ({
  privacyPolicyUrl: state.settings.privacyPolicyUrl,
  movementRetentionDays: state.settings.movementRetentionDays,
  messageRetentionDays: state.settings.messageRetentionDays,
  pprSettings: state.ppr.settings,
  facts: privacyPolicyFacts(),
  customsAvailable: state.customs.available,
});

const mapActionCreators = {
  setPrivacyPolicyUrl,
  setMovementRetentionDays,
  setMessageRetentionDays,
  loadPprSettings,
  savePprSettings,
};

export default connect(mapStateToProps, mapActionCreators)(PrivacySettingsForm);
