import React from 'react';
import '../../../i18n';
import {renderWithTheme, screen} from '../../../../test/renderWithTheme';

jest.mock('../../../containers/ReadAccessEmailListContainer', () => ({
  __esModule: true,
  default: () => <div data-testid="read-access-email-list"/>,
}));

import AdminReadAccessPage from './AdminReadAccessPage';

describe('AdminReadAccessPage', () => {
  afterEach(() => {
    delete (global as any).__CONF__;
  });

  it('describes the read access and shows the list', () => {
    renderWithTheme(<AdminReadAccessPage/>);

    expect(screen.getByText('Leserechte')).toBeInTheDocument();
    expect(screen.getByText(/sehen alle Bewegungen, wie Administratoren/)).toBeInTheDocument();
    expect(screen.queryByText(/PPR-Anfragen/)).toBeNull();
    expect(screen.getByTestId('read-access-email-list')).toBeInTheDocument();
  });

  it('tells that the logins see the PPR requests too, where PPR is on', () => {
    (global as any).__CONF__ = { ppr: true };
    renderWithTheme(<AdminReadAccessPage/>);

    expect(screen.getByText(/Sie sehen auch alle PPR-Anfragen, können sie aber nicht beantworten\./)).toBeInTheDocument();
  });
});
