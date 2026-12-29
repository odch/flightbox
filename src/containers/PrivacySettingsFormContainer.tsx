import {connect} from 'react-redux';
import {setMovementRetentionDays} from '../modules/settings/movementRetentionDays';
import {setMessageRetentionDays} from '../modules/settings/messageRetentionDays';
import {loadPprSettings, savePprSettings} from '../modules/ppr';
import PrivacySettingsForm from '../components/PrivacySettingsForm';
import {privacyPolicyFacts} from '../components/PrivacyPolicy/facts';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => ({
  movementRetentionDays: state.settings.movementRetentionDays,
  messageRetentionDays: state.settings.messageRetentionDays,
  pprSettings: state.ppr.settings,
  facts: privacyPolicyFacts(),
  customsAvailable: state.customs.available,
});

const mapActionCreators = {
  setMovementRetentionDays,
  setMessageRetentionDays,
  loadPprSettings,
  savePprSettings,
};

export default connect(mapStateToProps, mapActionCreators)(PrivacySettingsForm);
