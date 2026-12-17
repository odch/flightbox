import React from 'react';
import { renderWithTheme, screen } from '../../../test/renderWithTheme';
import AirstatReportForm from './AirstatReportForm';
import ReportForm from '../ReportForm';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: key => key }),
}));

jest.mock('./InternalDescription', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../ReportForm', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn(({ children }) => React.createElement('form', { 'data-testid': 'report-form' }, children)),
  };
});

const lastFormProps = () => {
  const calls = (ReportForm as unknown as jest.Mock).mock.calls;
  return calls[calls.length - 1][0];
};

const baseProps = {
  date: { year: 2026, month: 9 },
  internal: false,
  delimiter: ',',
  setDate: jest.fn(),
  setInternal: jest.fn(),
  setDelimiter: jest.fn(),
  generate: jest.fn(),
};

describe('AirstatReportForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('forwards the failure and the test hook to the report form', () => {
    renderWithTheme(<AirstatReportForm {...baseProps} failure="forbidden" dataCy="airstat-report" />);

    expect(lastFormProps().failure).toBe('forbidden');
    expect(lastFormProps().dataCy).toBe('airstat-report');
  });

  it('forwards no failure when there is none', () => {
    renderWithTheme(<AirstatReportForm {...baseProps} failure={null} dataCy="airstat-report" />);

    expect(lastFormProps().failure).toBeNull();
  });

  it('names the checkbox of the internal report', () => {
    const { container } = renderWithTheme(<AirstatReportForm {...baseProps} internal={true} />);

    const checkbox = container.querySelector('[data-cy="report-internal"]') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    expect(checkbox.type).toBe('checkbox');
    expect(checkbox.checked).toBe(true);
    expect(screen.getByTestId('report-form').contains(checkbox)).toBe(true);
  });
});
