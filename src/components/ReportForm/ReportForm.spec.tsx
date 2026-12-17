import React from 'react';
import { renderWithTheme, screen, fireEvent } from '../../../test/renderWithTheme';

// Keys as they are, except the failure texts, which come from the German
// locale (own keys only) with their values filled in as i18next does, so the
// tests see what an admin reads
jest.mock('react-i18next', () => {
  const de = require('../../locales/de.json');
  const PREFIX = 'report.failure.';
  const failureText = key => {
    const texts = de.report && de.report.failure;
    const name = key.slice(PREFIX.length);
    return texts && Object.prototype.hasOwnProperty.call(texts, name) ? texts[name] : key;
  };
  const withValues = (text, values = {}) =>
    text.replace(/{{\s*(\w+)\s*}}/g, (_, name) => String(values[name]));
  return {
    useTranslation: () => ({ t: (key, values) => (key.startsWith(PREFIX) ? withValues(failureText(key), values) : key) }),
    withTranslation: () => Component => Component,
    Trans: ({ i18nKey }) => i18nKey,
  };
});

jest.mock('../Input', () => {
  const React = require('react');
  return function MockInput({ type, value, onChange, disabled }) {
    return (
      <input
        data-testid={type === 'number' ? 'year-input' : 'input'}
        type={type || 'text'}
        value={value}
        onChange={onChange}
        disabled={disabled}
      />
    );
  };
});

jest.mock('../Button', () => {
  const React = require('react');
  return function MockButton({ label, type, disabled, icon, primary, dataCy }) {
    return (
      <button
        data-testid="submit-button"
        data-cy={dataCy}
        type={type || 'button'}
        disabled={disabled}
      >
        {label}
      </button>
    );
  };
});

jest.mock('../LabeledComponent', () => {
  const React = require('react');
  return function MockLabeledComponent({ label, component }) {
    return (
      <div>
        <label>{label}</label>
        {component}
      </div>
    );
  };
});

jest.mock('../MonthDropdown', () => {
  const React = require('react');
  return function MockMonthDropdown({ value, onChange }) {
    return (
      <select
        data-testid="month-dropdown"
        value={value || ''}
        onChange={e => onChange(Number(e.target.value))}
      >
        <option value="">--</option>
        <option value="1">January</option>
        <option value="6">June</option>
      </select>
    );
  };
});

jest.mock('./DelimiterDropdown', () => {
  const React = require('react');
  return function MockDelimiterDropdown({ value, onChange }) {
    return (
      <select
        data-testid="delimiter-dropdown"
        value={value}
        onChange={e => onChange(e.target.value)}
      >
        <option value=",">,</option>
        <option value=";">;</option>
      </select>
    );
  };
});

jest.mock('./FormatDropdown', () => {
  const React = require('react');
  return function MockFormatDropdown({ value, onChange }) {
    return (
      <select
        data-testid="format-dropdown"
        value={value}
        onChange={e => onChange(e.target.value)}
      >
        <option value="pdf">pdf</option>
        <option value="excel">excel</option>
      </select>
    );
  };
});

import ReportForm from './ReportForm';

const baseProps = {
  date: { year: 2024, month: 6 },
  setDate: jest.fn(),
  setDelimiter: jest.fn(),
  generate: jest.fn(),
  disabled: false,
  withMonth: true,
  withDelimiter: true,
};

describe('ReportForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders without crashing', () => {
    const { container } = renderWithTheme(<ReportForm {...baseProps} />);
    expect(container.firstChild).toBeTruthy();
  });

  it('renders year input', () => {
    renderWithTheme(<ReportForm {...baseProps} />);
    expect(screen.getByTestId('year-input')).toBeInTheDocument();
  });

  it('renders month dropdown when withMonth is true', () => {
    renderWithTheme(<ReportForm {...baseProps} withMonth={true} />);
    expect(screen.getByTestId('month-dropdown')).toBeInTheDocument();
  });

  it('does not render month dropdown when withMonth is false', () => {
    renderWithTheme(<ReportForm {...baseProps} withMonth={false} />);
    expect(screen.queryByTestId('month-dropdown')).not.toBeInTheDocument();
  });

  it('renders delimiter dropdown when withDelimiter is true', () => {
    renderWithTheme(<ReportForm {...baseProps} withDelimiter={true} />);
    expect(screen.getByTestId('delimiter-dropdown')).toBeInTheDocument();
  });

  it('does not render format dropdown by default', () => {
    renderWithTheme(<ReportForm {...baseProps} />);
    expect(screen.queryByTestId('format-dropdown')).not.toBeInTheDocument();
  });

  it('renders format dropdown when withFormat is true', () => {
    renderWithTheme(<ReportForm {...baseProps} withFormat={true} setFormat={jest.fn()} />);
    expect(screen.getByTestId('format-dropdown')).toBeInTheDocument();
  });

  it('passes the format value through to the dropdown', () => {
    renderWithTheme(
      <ReportForm {...baseProps} withFormat={true} format="excel" setFormat={jest.fn()} />
    );
    expect(screen.getByTestId('format-dropdown')).toHaveValue('excel');
  });

  it('calls setFormat when the format dropdown changes', () => {
    const setFormat = jest.fn();
    renderWithTheme(<ReportForm {...baseProps} withFormat={true} setFormat={setFormat} />);
    fireEvent.change(screen.getByTestId('format-dropdown'), { target: { value: 'excel' } });
    expect(setFormat).toHaveBeenCalledWith('excel');
  });

  it('does not render delimiter dropdown when withDelimiter is false', () => {
    renderWithTheme(<ReportForm {...baseProps} withDelimiter={false} />);
    expect(screen.queryByTestId('delimiter-dropdown')).not.toBeInTheDocument();
  });

  it('renders submit button with download label', () => {
    renderWithTheme(<ReportForm {...baseProps} />);
    expect(screen.getByText('common.download')).toBeInTheDocument();
  });

  it('disables submit button when no year', () => {
    renderWithTheme(
      <ReportForm {...baseProps} date={{ year: null, month: 6 }} />
    );
    expect(screen.getByTestId('submit-button')).toBeDisabled();
  });

  it('disables submit button when no month', () => {
    renderWithTheme(
      <ReportForm {...baseProps} date={{ year: 2024, month: null }} />
    );
    expect(screen.getByTestId('submit-button')).toBeDisabled();
  });

  it('enables submit button when year and month are set', () => {
    renderWithTheme(
      <ReportForm {...baseProps} date={{ year: 2024, month: 6 }} />
    );
    expect(screen.getByTestId('submit-button')).not.toBeDisabled();
  });

  it('disables all inputs when disabled prop is true', () => {
    renderWithTheme(<ReportForm {...baseProps} disabled={true} />);
    expect(screen.getByTestId('submit-button')).toBeDisabled();
  });

  it('calls generate with date and parameters on submit', () => {
    const generate = jest.fn();
    const { container } = renderWithTheme(
      <ReportForm {...baseProps as any} generate={generate} parameters={{ foo: 'bar' }} />
    );
    fireEvent.submit(container.querySelector('form')!);
    expect(generate).toHaveBeenCalledWith(
      { year: 2024, month: 6 },
      { foo: 'bar' }
    );
  });

  it('calls setDate when year input changes', () => {
    const setDate = jest.fn();
    renderWithTheme(
      <ReportForm {...baseProps} setDate={setDate} />
    );
    fireEvent.change(screen.getByTestId('year-input'), {
      target: { value: '2025' },
    });
    expect(setDate).toHaveBeenCalledWith({ year: 2025, month: 6 });
  });

  it('uses comma as default delimiter when delimiter prop is not provided', () => {
    renderWithTheme(
      <ReportForm {...baseProps} delimiter={undefined} />
    );
    const delimSelect = screen.getByTestId('delimiter-dropdown');
    expect((delimSelect as HTMLSelectElement).value).toBe(',');
  });

  it('renders children', () => {
    renderWithTheme(
      <ReportForm {...baseProps}>
        <div data-testid="child-content">Extra content</div>
      </ReportForm>
    );
    expect(screen.getByTestId('child-content')).toBeInTheDocument();
  });

  describe('test hooks', () => {
    it('names the form with its dataCy', () => {
      const { container } = renderWithTheme(<ReportForm {...baseProps} dataCy="landings-report" />);
      expect((container.querySelector('form') as HTMLFormElement).getAttribute('data-cy')).toBe('landings-report');
    });

    it('names the download button', () => {
      renderWithTheme(<ReportForm {...baseProps} />);
      expect(screen.getByTestId('submit-button').getAttribute('data-cy')).toBe('report-download');
    });
  });

  describe('failure', () => {
    const TEXTS = {
      forbidden: 'Nur Administratoren können Berichte erstellen.',
      invalidDate: 'Für diesen Zeitraum kann kein Bericht erstellt werden.',
      failed: 'Der Bericht konnte nicht erstellt werden. Bitte versuchen Sie es erneut.',
    };

    it('shows no message without a failure', () => {
      const { container } = renderWithTheme(<ReportForm {...baseProps} />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(container.querySelector('[data-cy="report-error"]')).toBeNull();
    });

    it('shows no message for a failure of null', () => {
      renderWithTheme(<ReportForm {...baseProps} failure={null} />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it.each(Object.entries(TEXTS))('tells the failure %s in German', (failure, text) => {
      renderWithTheme(<ReportForm {...baseProps} failure={failure as any} />);

      const alert = screen.getByRole('alert');
      expect(alert.getAttribute('data-cy')).toBe('report-error');
      expect(alert.getAttribute('data-failure')).toBe(failure);
      expect(alert.textContent).toBe(text);
    });

    it('shows the message after the download button, inside the form', () => {
      const { container } = renderWithTheme(<ReportForm {...baseProps} failure="forbidden" />);

      const alert = screen.getByRole('alert');
      expect((container.querySelector('form') as HTMLFormElement).contains(alert)).toBe(true);
      expect(screen.getByTestId('submit-button').compareDocumentPosition(alert)
        & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('keeps the download button usable after a failure', () => {
      renderWithTheme(<ReportForm {...baseProps} failure="failed" />);
      expect((screen.getByTestId('submit-button') as HTMLButtonElement).disabled).toBe(false);
    });

    // Names of Object.prototype members would resolve in a plain lookup and
    // hand a function to t(); an unknown value must never reach the page
    describe('movements that cannot be reported', () => {
      const TEXT = 'Einige Bewegungen können nicht in den Bericht übernommen werden. '
        + 'Bitte korrigieren Sie die Bewegungen mit diesen Referenznummern: ';

      it('names the movements to correct by their reference numbers', () => {
        renderWithTheme(<ReportForm {...baseProps}
          failure={{ kind: 'invalidMovements', references: ['DBAD', 'AODD'] } as any} />);

        const alert = screen.getByRole('alert');
        expect(alert.getAttribute('data-cy')).toBe('report-error');
        expect(alert.getAttribute('data-failure')).toBe('invalidMovements');
        expect(alert.textContent).toBe(`${TEXT}DBAD, AODD`);
      });

      it('names a single movement', () => {
        renderWithTheme(<ReportForm {...baseProps} failure={{ kind: 'invalidMovements', references: ['NA1'] } as any} />);

        expect(screen.getByRole('alert').textContent).toBe(`${TEXT}NA1`);
      });

      it('shows a reference number as text, never as markup', () => {
        const { container } = renderWithTheme(<ReportForm {...baseProps}
          failure={{ kind: 'invalidMovements', references: ['<b>NA1</b>'] } as any} />);

        expect(screen.getByRole('alert').textContent).toBe(`${TEXT}<b>NA1</b>`);
        expect(container.querySelector('[role="alert"] b')).toBeNull();
      });

      it('asks to correct the movements of the period when the server named none', () => {
        renderWithTheme(<ReportForm {...baseProps} failure={{ kind: 'invalidMovements', references: [] } as any} />);

        const alert = screen.getByRole('alert');
        expect(alert.getAttribute('data-failure')).toBe('invalidMovements');
        expect(alert.textContent).toBe('Einige Bewegungen können nicht in den Bericht übernommen werden. '
          + 'Bitte korrigieren Sie die Bewegungen dieses Zeitraums.');
      });

      it('keeps the download button usable', () => {
        renderWithTheme(<ReportForm {...baseProps} failure={{ kind: 'invalidMovements', references: ['NA1'] } as any} />);
        expect((screen.getByTestId('submit-button') as HTMLButtonElement).disabled).toBe(false);
      });

      describe.each([
        ['an unknown kind', { kind: 'unknown', references: ['NA1'] }],
        ['a kind of Object.prototype', { kind: 'constructor', references: ['NA1'] }],
        ['no reference numbers', { kind: 'invalidMovements' }],
        ['reference numbers that are no list', { kind: 'invalidMovements', references: 'NA1' }],
        ['a reference number that is no text', { kind: 'invalidMovements', references: ['NA1', 7] }],
        ['an inherited kind', Object.create({ kind: 'invalidMovements', references: ['NA1'] })],
        ['an array', ['invalidMovements']],
      ])('for %s', (_, failure) => {
        let consoleError;

        beforeEach(() => {
          consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        });

        afterEach(() => {
          consoleError.mockRestore();
        });

        it('tells a plain failure', () => {
          renderWithTheme(<ReportForm {...baseProps} failure={failure as any} />);

          const alert = screen.getByRole('alert');
          expect(alert.getAttribute('data-failure')).toBe('failed');
          expect(alert.textContent).toBe(TEXTS.failed);
        });
      });
    });

    describe.each(['unknown', 'constructor', 'toString', '__proto__', 'hasOwnProperty'])('for %s', failure => {
      let consoleError;

      beforeEach(() => {
        consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      });

      afterEach(() => {
        consoleError.mockRestore();
      });

      it('tells a plain failure', () => {
        renderWithTheme(<ReportForm {...baseProps} failure={failure as any} />);

        const alert = screen.getByRole('alert');
        expect(alert.getAttribute('data-failure')).toBe('failed');
        expect(alert.textContent).toBe(TEXTS.failed);
      });
    });
  });
});
