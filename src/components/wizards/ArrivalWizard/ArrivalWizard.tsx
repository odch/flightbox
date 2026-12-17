import PropTypes from 'prop-types';
import React from 'react';
import { useParams } from 'react-router-dom';
import MovementWizard from '../MovementWizard';
import { useTranslation } from 'react-i18next';
import AircraftPage from '../pages/AircraftPage';
import PilotPage from '../pages/PilotPage';
import PassengerPage from './pages/PassengerPage';
import DepartureArrivalPage from './pages/DepartureArrivalPage';
import FlightPage from '../../../containers/ArrivalFlightPageContainer';
import Finish from '../../../containers/ArrivalFinishContainer';
import LocationConfirmationDialog from '../../LocationConfirmationDialog';
import PassengerCountConfirmationDialog from '../../PassengerCountConfirmationDialog';
import {isUnknown as isUnknownAerodrome} from '../../../util/aerodromes';
import {needsPassengerCountConfirmation} from '../../../util/passengerCount';

const ArrivalWizard = props => {
  const { t } = useTranslation();
  const { departureKey, detectionDate, detectionRowId } = useParams();
  const pages = [
    {
      component: AircraftPage,
      label: t('movement.details.aircraftData'),
    },
    {
      component: PilotPage,
      label: t('movement.details.pilot'),
    },
    {
      component: PassengerPage,
      label: t('movement.details.passengers'),
      dialog: {
        predicate: data => Promise.resolve(needsPassengerCountConfirmation(data.passengerCount)),
        name: 'PASSENGER_COUNT_CONFIRMATION',
        component: PassengerCountConfirmationDialog,
      }
    },
    {
      component: DepartureArrivalPage,
      label: t('movement.details.flightInfo'),
      dialog: {
        predicate: data => data.location ? isUnknownAerodrome(data.location) : Promise.resolve(false),
        name: 'LOCATION_CONFIRMATION',
        component: LocationConfirmationDialog,
      }
    },
    {
      component: FlightPage,
      label: t('movement.details.flight'),
    },
  ];
  return (
    <MovementWizard
      {...props}
      initNewMovement={props.initNewMovement.bind(null, 'arrival')}
      initMovement={detectionRowId
        ? props.initNewMovementFromDetection.bind(null, 'arrival', detectionDate, detectionRowId)
        : departureKey
          ? props.initNewMovementFromMovement.bind(null, 'arrival', 'departure', departureKey)
          : null}
      editMovement={props.editMovement.bind(null, 'arrival')}
      pages={pages}
      className="ArrivalWizard"
      finishComponentClass={Finish}
      newMovementLabel={t('arrival.newLabel')}
      updateMovementLabel={t('arrival.editLabel')}
    />
  );
};

ArrivalWizard.propTypes = {
  wizard: PropTypes.object.isRequired,
  initNewMovement: PropTypes.func.isRequired,
  initNewMovementFromMovement: PropTypes.func.isRequired,
  initNewMovementFromDetection: PropTypes.func,
  editMovement: PropTypes.func.isRequired,
  leaveWizard: PropTypes.func,
  nextPage: PropTypes.func.isRequired,
  previousPage: PropTypes.func.isRequired,
  cancel: PropTypes.func.isRequired,
  finish: PropTypes.func.isRequired,
  saveMovement: PropTypes.func.isRequired,
  unsetCommitError: PropTypes.func.isRequired,
  showDialog: PropTypes.func.isRequired,
  hideDialog: PropTypes.func.isRequired,
};

export default ArrivalWizard;
