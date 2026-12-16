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
jest.mock('../../../containers/ArrivalFlightPageContainer', () => ({__esModule: true, default: () => null}));
jest.mock('../../../containers/ArrivalFinishContainer', () => ({__esModule: true, default: () => null}));
jest.mock('../../LocationConfirmationDialog', () => ({__esModule: true, default: () => null}));
jest.mock('../../../util/aerodromes', () => ({isUnknown: jest.fn()}));

import MovementWizard from '../MovementWizard';
import ArrivalWizard from './ArrivalWizard';

const props = () => ({
  wizard: {},
  initNewMovement: jest.fn(),
  initNewMovementFromMovement: jest.fn(),
  initNewMovementFromDetection: jest.fn(),
  editMovement: jest.fn(),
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
      <Route path="/arrival/new" element={<ArrivalWizard {...p}/>}/>
      <Route path="/arrival/new/:departureKey" element={<ArrivalWizard {...p}/>}/>
      <Route path="/arrival/new/detection/:detectionDate/:detectionRowId" element={<ArrivalWizard {...p}/>}/>
    </Routes>
  </MemoryRouter>
);

const wizardProps = () => {
  const calls = (MovementWizard as unknown as jest.Mock).mock.calls;
  return calls[calls.length - 1][0];
};

describe('ArrivalWizard', () => {
  beforeEach(() => {
    (MovementWizard as unknown as jest.Mock).mockClear();
  });

  it('binds initNewMovementFromDetection for the detection route', () => {
    const p = props();
    renderAt('/arrival/new/detection/2026-07-14/d_adsb_icao_4b0001_L_29712400', p);

    wizardProps().initMovement();
    expect(p.initNewMovementFromDetection).toHaveBeenCalledWith('arrival', '2026-07-14', 'd_adsb_icao_4b0001_L_29712400');
    expect(p.initNewMovementFromMovement).not.toHaveBeenCalled();
  });

  it('still binds initNewMovementFromMovement for a departure key', () => {
    const p = props();
    renderAt('/arrival/new/dep-1', p);

    wizardProps().initMovement();
    expect(p.initNewMovementFromMovement).toHaveBeenCalledWith('arrival', 'departure', 'dep-1');
    expect(p.initNewMovementFromDetection).not.toHaveBeenCalled();
  });

  it('passes no initMovement for a plain new arrival', () => {
    renderAt('/arrival/new', props());
    expect(wizardProps().initMovement).toBeNull();
  });
});
