import { connect } from 'react-redux';
import { loadPprRequests } from '../modules/ppr';
import PprRequestList from '../components/PprRequestList';
import { RootState } from '../modules';

// The list of all requests for the logins with read access: as in the admin
// area (PprRequestListContainer), but without answers and without the
// settings above it, which are for admins only
const mapStateToProps = (state: RootState) => ({
  data: state.ppr.data,
  loading: state.ppr.loading,
  // data holds all requests (not those of the pilot's own list)
  loaded: state.ppr.scope === 'all',
  loadFailed: state.ppr.loadFailed,
  settingsReady: true,
  readOnly: true,
});

const mapActionCreators = {
  loadPprRequests: () => loadPprRequests('all'),
};

export default connect(mapStateToProps, mapActionCreators)(PprRequestList);
