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
import DepartureWizard from '../components/wizards/DepartureWizard';
import {isLocked, mayChangeMovement, MovementChanger} from '../util/movements';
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

  return {
    auth: state.auth,
    route: ownProps.route,
    wizard: state.ui.wizard,
    lockDateLoading,
    locked,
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
  showDialog,
  hideDialog,
  saveMovement,
  unsetCommitError,
  loadLockDate,
  loadAircraftSettings,
};

export default connect(mapStateToProps, mapActionCreators)(DepartureWizard);
