import React from 'react';
import { renderWithTheme, screen, fireEvent } from '../../../test/renderWithTheme';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: key => key }),
  withTranslation: () => Component => {
    const WrappedComponent = props => <Component {...props} t={key => key} />;
    WrappedComponent.displayName = `withTranslation(${Component.displayName || Component.name})`;
    return WrappedComponent;
  },
}));

jest.mock('../MaterialIcon', () => {
  const React = require('react');
  return function MockMaterialIcon({ icon }) {
    return <span data-testid="material-icon" data-icon={icon} />;
  };
});

jest.mock('../VerticalHeaderLayout', () => {
  const React = require('react');
  return function MockLayout({ children }) {
    return <div data-testid="layout">{children}</div>;
  };
});

jest.mock('../JumpNavigation', () => {
  const React = require('react');
  return function MockJumpNav() {
    return <div data-testid="jump-nav" />;
  };
});

jest.mock('../ModalDialog', () => {
  const React = require('react');
  return function MockModalDialog({ content }) {
    return <div data-testid="modal-dialog">{content}</div>;
  };
});

import PprStatusList from './PprStatusList';
import dates from '../../util/dates';

const pendingRequest = {
  key: 'req-1',
  immatriculation: 'HB-ABC',
  firstname: 'Max',
  lastname: 'Muster',
  plannedDate: '2026-04-15',
  plannedTime: '10:30',
  flightType: 'private',
  status: 'pending',
};

const approvedRequest = {
  ...pendingRequest,
  key: 'req-2',
  immatriculation: 'HB-XYZ',
  status: 'approved',
};

// Arrays in __CONF__ arrive as index-keyed objects (packinize in
// projects/index.js). Langenthal: the asphalt runway 05/23 and the grass
// runway 05R/23L.
const LSPL_RUNWAYS = {
  0: { name: '05', type: 'A' },
  1: { name: '23', type: 'A' },
  2: { name: '05R', type: 'G' },
  3: { name: '23L', type: 'G' },
};

const rejectedRequest = {
  ...pendingRequest,
  key: 'req-3',
  status: 'rejected',
  reviewRemarks: 'Bad weather',
};

describe('PprStatusList', () => {
  const defaultProps = {
    data: [],
    loading: false,
    deleteFailed: false,
    loadPprRequests: jest.fn(),
    deletePprRequest: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('calls loadPprRequests on mount', () => {
    renderWithTheme(<PprStatusList {...defaultProps} />);
    expect(defaultProps.loadPprRequests).toHaveBeenCalledTimes(1);
  });

  it('shows loading state', () => {
    renderWithTheme(<PprStatusList {...defaultProps} loading={true} />);
    expect(screen.getByText('common.loading')).toBeTruthy();
  });

  it('shows empty message when no requests', () => {
    renderWithTheme(<PprStatusList {...defaultProps} />);
    expect(screen.getByText('ppr.noRequests')).toBeTruthy();
  });

  describe('runway', () => {
    afterEach(() => {
      delete (global as any).__CONF__;
    });

    it('shows the runway the pilot chose next to the flight type', () => {
      (global as any).__CONF__ = { aerodrome: { runways: LSPL_RUNWAYS } };
      const { container } = renderWithTheme(<PprStatusList {...defaultProps} data={[{ ...pendingRequest, runwayType: 'A' }]} />);

      const runway = container.querySelector('[data-cy="ppr-runway"]')!;
      expect(runway.textContent).toBe('ppr.runwayTypes.A (05/23)');
      expect(runway.previousElementSibling!.textContent).toBe('flightTypes.private');
    });

    it('shows none for a request without runway', () => {
      const { container } = renderWithTheme(<PprStatusList {...defaultProps} data={[pendingRequest]} />);
      expect(container.querySelector('[data-cy="ppr-runway"]')).toBeNull();
    });
  });

  it('renders request cards', () => {
    renderWithTheme(
      <PprStatusList {...defaultProps} data={[pendingRequest, approvedRequest]} />
    );
    expect(screen.getByText('HB-ABC')).toBeTruthy();
    expect(screen.getByText('ppr.status.pending')).toBeTruthy();
    expect(screen.getByText('ppr.status.approved')).toBeTruthy();
  });

  // Pilots see their next flights first, not their oldest requests
  it('shows the requests in groups: open, upcoming and past ones', () => {
    const localDate = jest.spyOn(dates, 'localDate').mockReturnValue('2026-04-15');
    try {
      const pastRequest = { ...approvedRequest, key: 'req-9', immatriculation: 'HB-OLD', plannedDate: '2026-04-01' };
      renderWithTheme(<PprStatusList {...defaultProps} data={[pastRequest, approvedRequest, pendingRequest]} />);

      const headings = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent);
      expect(headings).toEqual(['ppr.groups.open 1', 'ppr.groups.upcoming 1', 'ppr.groups.past 1']);
      const cards = screen.getAllByText(/^HB-/).map(el => el.textContent);
      expect(cards).toEqual(['HB-ABC', 'HB-XYZ', 'HB-OLD']);
    } finally {
      localDate.mockRestore();
    }
  });

  it('shows the planned date in the date format of the app', () => {
    renderWithTheme(<PprStatusList {...defaultProps} data={[pendingRequest]} />);
    expect(screen.getByText('15.04.2026')).toBeTruthy();
  });

  it('shows delete button only for pending requests', () => {
    renderWithTheme(
      <PprStatusList {...defaultProps} data={[pendingRequest, approvedRequest]} />
    );
    const deleteButtons = screen.getAllByText('common.delete');
    expect(deleteButtons).toHaveLength(1);
  });

  it('shows confirmation dialog before deleting', () => {
    renderWithTheme(
      <PprStatusList {...defaultProps} data={[pendingRequest]} />
    );
    fireEvent.click(screen.getByText('common.delete'));
    expect(screen.getByText('ppr.deleteConfirm')).toBeTruthy();
    expect(defaultProps.deletePprRequest).not.toHaveBeenCalled();
  });

  it('calls deletePprRequest after confirming', () => {
    renderWithTheme(
      <PprStatusList {...defaultProps} data={[pendingRequest]} />
    );
    fireEvent.click(screen.getByText('common.delete'));
    // Click the confirm delete button in the dialog
    const deleteButtons = screen.getAllByText('common.delete');
    fireEvent.click(deleteButtons[deleteButtons.length - 1]);
    expect(defaultProps.deletePprRequest).toHaveBeenCalledWith('req-1');
  });

  it('shows review remarks for rejected requests', () => {
    renderWithTheme(
      <PprStatusList {...defaultProps} data={[rejectedRequest]} />
    );
    expect(screen.getByText('Bad weather')).toBeTruthy();
  });

  it('shows the admin\'s remarks on approved requests', () => {
    const approvedWithRemarks = { ...approvedRequest, reviewRemarks: 'RWY 26 only, call TWR 15 min before' };
    renderWithTheme(<PprStatusList {...defaultProps} data={[approvedWithRemarks]}/>);
    expect(screen.getByText('RWY 26 only, call TWR 15 min before')).toBeTruthy();
  });

  it('shows a revoked approval with its reason, and it cannot be deleted', () => {
    const revoked = { ...approvedRequest, status: 'revoked', reviewRemarks: 'Runway works' };
    renderWithTheme(<PprStatusList {...defaultProps} data={[revoked]}/>);

    expect(screen.getByText('ppr.status.revoked')).toBeTruthy();
    expect(screen.getByText('Runway works')).toBeTruthy();
    expect(screen.queryByText('common.delete')).toBeNull();
  });

  it('shows delete failed error', () => {
    renderWithTheme(
      <PprStatusList {...defaultProps} deleteFailed={true} />
    );
    expect(screen.getByText('ppr.deleteFailed')).toBeTruthy();
  });
});
