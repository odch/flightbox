import React, {useEffect} from 'react';
import {connect} from 'react-redux';
import {
  editFromRow,
  loadLinkCandidates,
  loadPilots,
  performAction,
  recordFromRow,
  setDate,
  watchDayStart,
  watchDayStop,
} from '../modules/movementDetections';
import OperatorCheck, {OperatorCheckProps} from '../components/OperatorCheck';
import {RootState} from '../modules';

const OperatorCheckContainer = (props: OperatorCheckProps) => {
  useEffect(() => {
    props.watchDayStart();
    return () => {
      props.watchDayStop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <OperatorCheck {...props}/>;
};

const mapStateToProps = (state: RootState) => ({
  date: state.movementDetections.date,
  day: state.movementDetections.day,
  pendingActions: state.movementDetections.pendingActions,
  actionError: state.movementDetections.actionError,
  pilots: state.movementDetections.pilots,
  linkCandidates: state.movementDetections.linkCandidates,
});

const mapActionCreators = {
  setDate,
  performAction,
  loadPilots,
  loadLinkCandidates,
  recordFromRow,
  editFromRow,
  watchDayStart,
  watchDayStop,
};

export default connect(mapStateToProps, mapActionCreators)(OperatorCheckContainer as any);
