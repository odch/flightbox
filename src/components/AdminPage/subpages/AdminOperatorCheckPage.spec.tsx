import React from 'react';
import {renderWithTheme, screen} from '../../../../test/renderWithTheme';

jest.mock('../../../containers/OperatorCheckContainer', () => ({
  __esModule: true,
  default: () => <div data-testid="operator-check-container"/>,
}));

import AdminOperatorCheckPage from './AdminOperatorCheckPage';

describe('AdminOperatorCheckPage', () => {
  it('renders the operator check container', () => {
    renderWithTheme(<AdminOperatorCheckPage/>);
    expect(screen.getByTestId('operator-check-container')).toBeInTheDocument();
  });
});
