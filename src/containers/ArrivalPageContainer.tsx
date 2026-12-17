import {connect} from 'react-redux';
import {
  finish,
  hideDialog,
  nextPage,
  previousPage,
  showDialog,
  unsetCommitError,
  updateValues,
} from '../modules/ui/wizard';
import {cancelWizard} from '../modules/ui/movements';
import {
  editMovement,
  leaveWizard,
  initNewMovement,
  initNewMovementFromMovement,
  initNewMovementFromDetection,
  saveMovement,
} from '../modules/movements';
import {loadLockDate} from '../modules/settings/lockDate';
import {loadAircraftSettings} from '../modules/settings/aircrafts';
import {isLocked, mayChangeMovement, MovementChanger} from '../util/movements';
import ArrivalWizard from '../components/wizards/ArrivalWizard';
import {RootState} from '../modules';

const mapStateToProps = (state: RootState, ownProps: any) => {
  let lockDateLoading = true;
  let locked = true;

  const lockDateState = state.settings.lockDate;
  if (lockDateState && state.ui.wizard.initialized === true) {
    lockDateLoading = lockDateState.loading;
    const values = state.ui.wizard.values as any;
    // An existing movement of another the user may only see (e.g. a login
    // with read access opening it by its address) opens read-only too
    locked = isLocked(values, lockDateState.date)
      || (typeof values.key === 'string'
        && !mayChangeMovement(state.auth.data as MovementChanger | undefined, values));
  }

  // The landing fees are computed from the club and the home-base aircraft
  // lists, so the pages wait until both are in the store
  const aircrafts = state.settings.aircrafts || {};
  const missingLists = ['club', 'homeBase'].filter(type => !aircrafts[type]);
  const aircraftListsFailed = missingLists.some(type => aircrafts.loadFailed?.[type] === true);

  return {
    auth: state.auth,
    route: ownProps.route,
    wizard: state.ui.wizard,
    lockDateLoading,
    locked,
    aircraftListsLoading: missingLists.length > 0,
    aircraftListsFailed,
  };
};

const mapActionCreators = {
  initNewMovement,
  initNewMovementFromMovement,
  initNewMovementFromDetection,
  editMovement,
  updateValues,
  nextPage,
  previousPage,
  cancel: cancelWizard,
  leaveWizard,
  finish,
  saveMovement,
  unsetCommitError,
  loadLockDate,
  loadAircraftSettings,
  showDialog,
  hideDialog,
};

export default connect(mapStateToProps, mapActionCreators)(ArrivalWizard);
