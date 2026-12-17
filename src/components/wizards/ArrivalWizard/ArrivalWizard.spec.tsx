import React from 'react';
import { render } from '@testing-library/react';

let mockWizardProps: any = null;

jest.mock('../MovementWizard', () => (props: any) => {
  mockWizardProps = props;
  return null;
});

jest.mock('react-router-dom', () => ({
  useParams: () => ({}),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../pages/AircraftPage', () => () => null);
jest.mock('../pages/PilotPage', () => () => null);
jest.mock('./pages/PassengerPage', () => () => null);
jest.mock('./pages/DepartureArrivalPage', () => () => null);
jest.mock('../../../containers/ArrivalFlightPageContainer', () => () => null);
jest.mock('../../../containers/ArrivalFinishContainer', () => () => null);
jest.mock('../../../util/aerodromes', () => ({ isUnknown: jest.fn() }));

import ArrivalWizard from './ArrivalWizard';
import PassengerPage from './pages/PassengerPage';
import PassengerCountConfirmationDialog from '../../PassengerCountConfirmationDialog';

describe('ArrivalWizard', () => {
  const passengerPage = () => {
    mockWizardProps = null;
    render(
      <ArrivalWizard
        wizard={{}}
        initNewMovement={jest.fn()}
        initNewMovementFromMovement={jest.fn()}
        editMovement={jest.fn()}
        updateValues={jest.fn()}
        nextPage={jest.fn()}
        previousPage={jest.fn()}
        cancel={jest.fn()}
        finish={jest.fn()}
        showDialog={jest.fn()}
        hideDialog={jest.fn()}
        saveMovement={jest.fn()}
        unsetCommitError={jest.fn()}
      />
    );
    return mockWizardProps.pages.find(page => page.component === PassengerPage);
  };

  describe('passenger page', () => {
    afterEach(() => {
      delete (global as any).__CONF__;
    });

    it('has the dialog to confirm the passenger count', () => {
      const { dialog } = passengerPage();

      expect(dialog.name).toBe('PASSENGER_COUNT_CONFIRMATION');
      expect(dialog.component).toBe(PassengerCountConfirmationDialog);
    });

    it('asks above the threshold of the project config', async () => {
      (global as any).__CONF__ = { confirmPassengerCountAbove: 10 };
      const { dialog } = passengerPage();

      await expect(dialog.predicate({ passengerCount: 11 })).resolves.toBe(true);
      await expect(dialog.predicate({ passengerCount: 10 })).resolves.toBe(false);
    });

    it('never asks where the project config sets no threshold', async () => {
      (global as any).__CONF__ = {};
      const { dialog } = passengerPage();

      await expect(dialog.predicate({ passengerCount: 316 })).resolves.toBe(false);
    });
  });

  it('passes leaveWizard on to the wizard', () => {
    const leaveWizard = jest.fn();
    mockWizardProps = null;
    render(
      <ArrivalWizard
        wizard={{}}
        initNewMovement={jest.fn()}
        initNewMovementFromMovement={jest.fn()}
        editMovement={jest.fn()}
        leaveWizard={leaveWizard}
        updateValues={jest.fn()}
        nextPage={jest.fn()}
        previousPage={jest.fn()}
        cancel={jest.fn()}
        finish={jest.fn()}
        showDialog={jest.fn()}
        hideDialog={jest.fn()}
        saveMovement={jest.fn()}
        unsetCommitError={jest.fn()}
      />
    );

    expect(mockWizardProps.leaveWizard).toBe(leaveWizard);
  });
});
