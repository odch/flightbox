import {connect} from 'react-redux';
import AssociatedMovement from '../components/MovementList/AssociatedMovement';
import {loadMovement} from '../modules/movements';
import {FORBIDDEN_MOVEMENT} from '../modules/movements/reducer';
import {RootState} from '../modules';

interface OwnProps {
  // From the list API: null while nothing is stored yet; a partner type
  // without a key for a partner the user may not read.
  associatedMovement?: { type: string; key?: string } | null;
}

const partnerOf = (state: RootState, associatedMovement: { type: string; key?: string }) => {
  if (!['departure', 'arrival'].includes(associatedMovement.type)) {
    return null;
  }
  // Recorded by another person: shown at once, never loaded.
  if (typeof associatedMovement.key !== 'string') {
    return FORBIDDEN_MOVEMENT;
  }
  return state.movements.byKey[associatedMovement.key];
};

const mapStateToProps = (state: RootState, ownProps: OwnProps) => ({
  associatedMovementData: !ownProps.associatedMovement
    ? undefined
    : partnerOf(state, ownProps.associatedMovement),
});

const mapActionCreators = {
  loadMovement,
};

export default connect(mapStateToProps, mapActionCreators)(AssociatedMovement);
