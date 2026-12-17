import React from 'react';
import { render } from '@testing-library/react';

let mockParams: Record<string, string> = {};

jest.mock('react-router-dom', () => ({
  useParams: () => mockParams,
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../../../../containers/ArrivalFinishContainer', () => () => <div data-testid="finish" />);
jest.mock('../../../VerticalHeaderLayout', () => ({ children }: any) => <div>{children}</div>);
jest.mock('../../../Centered', () => ({ children }: any) => <div data-testid="centered">{children}</div>);
jest.mock('../../../MaterialIcon', () => () => <span />);

import ArrivalPaymentPage from '.';

const createProps = (overrides: any = {}) => ({
  loadLockDate: jest.fn(),
  loadAircraftSettings: jest.fn(),
  initMovement: null,
  editMovement: jest.fn(),
  initNewMovement: jest.fn(),
  leaveWizard: jest.fn(),
  wizard: { initialized: false },
  lockDateLoading: true,
  finish: jest.fn(),
  ...overrides,
});

describe('<ArrivalPaymentPage>', () => {
  beforeEach(() => {
    mockParams = {};
  });

  it('loads the arrival of its address on mount', () => {
    mockParams = { key: 'arrival-key' };
    const props = createProps();
    render(<ArrivalPaymentPage {...props} />);

    expect(props.editMovement).toHaveBeenCalledWith('arrival', 'arrival-key');
    expect(props.leaveWizard).not.toHaveBeenCalled();
  });

  // The load may still be running when the page goes (the API can take
  // seconds): leaving tells the sagas to drop it.
  it('calls leaveWizard when it unmounts, not before', () => {
    mockParams = { key: 'arrival-key' };
    const props = createProps();
    const { rerender, unmount } = render(<ArrivalPaymentPage {...props} />);
    rerender(<ArrivalPaymentPage {...props} />);

    expect(props.leaveWizard).not.toHaveBeenCalled();

    unmount();

    expect(props.leaveWizard).toHaveBeenCalledTimes(1);
  });
});
