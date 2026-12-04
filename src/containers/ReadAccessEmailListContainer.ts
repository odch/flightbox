import {connect} from 'react-redux';
import {grantReadAccess, loadReadAccess, revokeReadAccess} from '../modules/settings/readAccess';
import ReadAccessEmailList from '../components/ReadAccessEmailList';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState) => ({
  readAccess: state.settings.readAccess,
});

const mapActionCreators = {
  loadReadAccess,
  grantReadAccess,
  revokeReadAccess,
};

export default connect(mapStateToProps, mapActionCreators)(ReadAccessEmailList);
