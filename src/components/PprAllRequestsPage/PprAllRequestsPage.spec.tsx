import React from 'react';
import { renderWithTheme, screen } from '../../../test/renderWithTheme';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../VerticalHeaderLayout', () => ({
  __esModule: true,
  default: ({ children }: any) => <div>{children}</div>,
}));

jest.mock('../JumpNavigation', () => ({
  __esModule: true,
  default: () => <nav data-testid="jump-navigation"/>,
}));

jest.mock('../../containers/PprReadOnlyRequestListContainer', () => ({
  __esModule: true,
  default: () => <div data-testid="ppr-request-list"/>,
}));

import PprAllRequestsPage from './PprAllRequestsPage';

describe('PprAllRequestsPage', () => {
  it('shows the requests under a heading, with the note that they are only to be seen', () => {
    renderWithTheme(<PprAllRequestsPage/>);

    expect(screen.getByTestId('jump-navigation')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'ppr.allRequests' })).toBeInTheDocument();
    expect(screen.getByText('ppr.readOnlyInfo')).toBeInTheDocument();
    expect(screen.getByTestId('ppr-request-list')).toBeInTheDocument();
  });
});
