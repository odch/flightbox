import { connect } from 'react-redux';
import { loadHelpText, saveHelpText } from '../modules/settings/helpText';
import HelpTextForm from '../components/HelpTextForm';
import { RootState } from '../modules';

const mapStateToProps = (state: RootState) => ({
  helpText: state.settings.helpText,
});

const mapActionCreators = {
  loadHelpText,
  saveHelpText,
};

export default connect(mapStateToProps, mapActionCreators)(HelpTextForm);
