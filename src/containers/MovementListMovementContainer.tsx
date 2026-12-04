import {connect} from 'react-redux';
import {startCustoms} from '../modules/customs';
import Movement from '../components/MovementList/Movement';
import {mayChangeMovement, MovementChanger} from '../util/movements';
import {RootState} from '../modules';

interface OwnProps {
  data: { createdBy?: unknown };
}

const mapStateToProps = (state: RootState, ownProps: OwnProps) => ({
  customs: state.customs,
  aerodromes: state.aerodromes,
  // The logins with read access see the movements of others too, but may
  // change only their own (as the database rules)
  readOnly: !mayChangeMovement(state.auth.data as MovementChanger | undefined, ownProps.data),
});

const mapActionCreators = {
  onStartCustoms: startCustoms,
};

export default connect(mapStateToProps, mapActionCreators)(Movement);
