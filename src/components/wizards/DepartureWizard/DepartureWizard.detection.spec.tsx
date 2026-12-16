import React from 'react';
import {render} from '@testing-library/react';
import {MemoryRouter, Route, Routes} from 'react-router-dom';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key}),
}));
jest.mock('../MovementWizard', () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));
jest.mock('../pages/AircraftPage', () => ({__esModule: true, default: () => null}));
jest.mock('../pages/PilotPage', () => ({__esModule: true, default: () => null}));
jest.mock('./pages/PassengerPage', () => ({__esModule: true, default: () => null}));
jest.mock('./pages/DepartureArrivalPage', () => ({__esModule: true, default: () => null}));
jest.mock('../../../containers/DepartureFlightPageContainer', () => ({__esModule: true, default: () => null}));
jest.mock('./CommitRequirementsDialog', () => ({__esModule: true, default: () => null}));
jest.mock('../../LocationConfirmationDialog', () => ({__esModule: true, default: () => null}));
jest.mock('./Finish', () => ({__esModule: true, default: () => null}));
jest.mock('../../../util/aerodromes', () => ({isUnknown: jest.fn()}));

import MovementWizard from '../MovementWizard';
import DepartureWizard from './DepartureWizard';

const props = () => ({
  wizard: {},
  initNewMovement: jest.fn(),
  initNewMovementFromMovement: jest.fn(),
  initNewMovementFromDetection: jest.fn(),
  editMovement: jest.fn(),
  updateValues: jest.fn(),
  nextPage: jest.fn(),
  previousPage: jest.fn(),
  cancel: jest.fn(),
  finish: jest.fn(),
  saveMovement: jest.fn(),
  unsetCommitError: jest.fn(),
  showDialog: jest.fn(),
  hideDialog: jest.fn(),
});

const renderAt = (path: string, p: any) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/departure/new" element={<DepartureWizard {...p}/>}/>
      <Route path="/departure/new/:arrivalKey" element={<DepartureWizard {...p}/>}/>
      <Route path="/departure/new/detection/:detectionDate/:detectionRowId" element={<DepartureWizard {...p}/>}/>
    </Routes>
  </MemoryRouter>
);

const wizardProps = () => {
  const calls = (MovementWizard as unknown as jest.Mock).mock.calls;
  return calls[calls.length - 1][0];
};

describe('DepartureWizard', () => {
  beforeEach(() => {
    (MovementWizard as unknown as jest.Mock).mockClear();
  });

  it('binds initNewMovementFromDetection for the detection route', () => {
    const p = props();
    renderAt('/departure/new/detection/2026-07-14/d_adsb_icao_4b1a2c_T_29712345', p);

    wizardProps().initMovement();
    expect(p.initNewMovementFromDetection).toHaveBeenCalledWith('departure', '2026-07-14', 'd_adsb_icao_4b1a2c_T_29712345');
    expect(p.initNewMovementFromMovement).not.toHaveBeenCalled();
  });

  it('still binds initNewMovementFromMovement for an arrival key', () => {
    const p = props();
    renderAt('/departure/new/arr-1', p);

    wizardProps().initMovement();
    expect(p.initNewMovementFromMovement).toHaveBeenCalledWith('departure', 'arrival', 'arr-1');
  });

  it('passes no initMovement for a plain new departure', () => {
    renderAt('/departure/new', props());
    expect(wizardProps().initMovement).toBeNull();
  });
});
