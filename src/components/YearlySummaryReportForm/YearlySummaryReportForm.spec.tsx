import React from 'react';
import { renderWithTheme } from '../../../test/renderWithTheme';
import YearlySummaryReportForm from './YearlySummaryReportForm';
import ReportForm from '../ReportForm';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: key => key }),
  Trans: ({ i18nKey }) => i18nKey,
}));

jest.mock('./Description', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../ReportForm', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn(({ children }) => React.createElement('form', null, children)),
  };
});

const lastFormProps = () => {
  const calls = (ReportForm as unknown as jest.Mock).mock.calls;
  return calls[calls.length - 1][0];
};

const baseProps = {
  date: { year: 2026 },
  delimiter: ',',
  setDate: jest.fn(),
  setDelimiter: jest.fn(),
  generate: jest.fn(),
};

describe('YearlySummaryReportForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('forwards the failure and the test hook to the report form', () => {
    renderWithTheme(<YearlySummaryReportForm {...baseProps} failure="invalidDate" dataCy="yearly-summary-report" />);

    expect(lastFormProps().failure).toBe('invalidDate');
    expect(lastFormProps().dataCy).toBe('yearly-summary-report');
    expect(lastFormProps().withMonth).toBe(false);
  });

  it('forwards no failure when there is none', () => {
    renderWithTheme(<YearlySummaryReportForm {...baseProps} failure={null} />);

    expect(lastFormProps().failure).toBeNull();
  });
});
