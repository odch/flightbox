import {connect} from 'react-redux';
import {loadPrivacyPolicy} from '../modules/settings/privacyPolicy';
import PrivacyPolicyPage from '../components/PrivacyPolicyPage';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => ({
  visible: state.settings.privacyPolicy.visible,
  privacyPolicyUrl: state.settings.privacyPolicyUrl.url,
});

const mapActionCreators = {
  loadPrivacyPolicy,
};

export default connect(mapStateToProps, mapActionCreators)(PrivacyPolicyPage);
