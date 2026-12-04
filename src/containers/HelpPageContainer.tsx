import {connect} from 'react-redux';
import HelpPage from '../components/HelpPage';
import {loadHelpText} from '../modules/settings/helpText';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => ({
  helpText: state.settings.helpText.text,
});

const mapActionCreators = {
  loadHelpText,
};

export default connect(mapStateToProps, mapActionCreators)(HelpPage);
