import PropTypes from 'prop-types';
import React from 'react';
import styled from 'styled-components';
import { useTranslation } from 'react-i18next';
import Input from '../Input';
import Button from '../Button';
import LabeledComponent from '../LabeledComponent';
import MonthDropdown from '../MonthDropdown';
import DelimiterDropdown from './DelimiterDropdown';
import FormatDropdown from './FormatDropdown';
import ErrorMessage from '../CommitFailureDialog/ErrorMessage';
import { ReportFailure } from '../../modules/reports/actions';

const StyledLabeledComponent = styled(LabeledComponent)`
  width: 50%;
  margin-bottom: 1.5em;

  @media (max-width: 768px) {
    width: 100%;
  }
`;

const handleSubmit = (generate, date, parameters, e) => {
  e.preventDefault();
  generate(date, parameters);
};

const parseNumber = value => {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    if (/^\d+$/.test(value)) {
      const numberValue = parseInt(value);
      if (numberValue > 0) {
        return numberValue;
      }
    }
  }
  return null;
};

const handleYearChange = (props, e) => props.setDate({
  year: parseNumber(e.target.value),
  month: props.date.month,
});

const handleMonthChange = (props, value) => props.setDate({
  year: props.date.year,
  month: value
});

const FAILURE_TEXTS = Object.freeze({
  forbidden: 'report.failure.forbidden',
  invalidDate: 'report.failure.invalidDate',
  invalidMovements: 'report.failure.invalidMovements',
  failed: 'report.failure.failed',
});

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// Movements that cannot be reported: an object of its own with that kind
// and a list of reference numbers that are all texts.
const isInvalidMovements = failure => failure !== null
  && typeof failure === 'object'
  && !Array.isArray(failure)
  && own(failure, 'kind') && failure.kind === 'invalidMovements'
  && own(failure, 'references') && Array.isArray(failure.references)
  && failure.references.every(reference => typeof reference === 'string');

// The kind of the failure, its text and the values of the text. Own keys
// only: a plain lookup would answer members of Object.prototype
// (constructor, toString) for such a value. Anything unknown is a plain
// failure, so neither the translation key nor the attribute comes from
// state; the reference numbers are shown as text. Without reference numbers
// the text asks for the movements of the period, instead of ending in an
// empty list.
const knownFailure = (failure): { kind: string; text: string; values?: { references: string } } => {
  if (isInvalidMovements(failure)) {
    return failure.references.length > 0
      ? {
        kind: 'invalidMovements',
        text: FAILURE_TEXTS.invalidMovements,
        values: { references: failure.references.join(', ') },
      }
      : { kind: 'invalidMovements', text: 'report.failure.invalidMovementsUnnamed' };
  }
  return typeof failure === 'string' && failure !== 'invalidMovements' && own(FAILURE_TEXTS, failure)
    ? { kind: failure, text: FAILURE_TEXTS[failure] }
    : { kind: 'failed', text: FAILURE_TEXTS.failed };
};

const ReportForm = ({
  disabled,
  children,
  date,
  delimiter = ',',
  format = 'pdf',
  withMonth = true,
  withDelimiter = true,
  withFormat = false,
  setDate,
  setDelimiter,
  setFormat,
  generate,
  parameters,
  failure,
  dataCy,
}: {
  disabled?: boolean;
  children?: React.ReactNode;
  date?: { year?: number | null; month?: number | null };
  delimiter?: string;
  format?: string;
  withMonth?: boolean;
  withDelimiter?: boolean;
  withFormat?: boolean;
  setDate: (date: any) => void;
  setDelimiter?: (delimiter: string) => void;
  setFormat?: (format: string) => void;
  generate: (date: any, parameters: any) => void;
  parameters?: any;
  failure?: ReportFailure | null;
  dataCy?: string;
}) => {
  const { t } = useTranslation();
  const shownFailure = failure ? knownFailure(failure) : null;
  const year = date && date.year ? date.year : '';
  const month = date && date.month ? date.month : null;

  const yearInput = (
    <Input
      type="number"
      value={year}
      onChange={handleYearChange.bind(null, { setDate, date })}
    />
  );
  const monthInput = (
    <MonthDropdown
      value={month}
      onChange={handleMonthChange.bind(null, { setDate, date })}
    />
  );

  const delimiterInput = (
    <DelimiterDropdown
      value={delimiter}
      onChange={setDelimiter}
    />
  )

  const formatInput = (
    <FormatDropdown
      value={format}
      onChange={setFormat}
    />
  )

  return (
    <form
      className="ReportForm"
      data-cy={dataCy}
      onSubmit={handleSubmit.bind(null, generate, date, parameters)}
    >
      <fieldset disabled={disabled}>
        <StyledLabeledComponent label={t('report.year')} component={yearInput}/>
        {withMonth && <StyledLabeledComponent label={t('report.month')} component={monthInput}/>}
        {withDelimiter && <StyledLabeledComponent label={t('report.delimiter')} component={delimiterInput}/>}
        {withFormat && <StyledLabeledComponent label={t('report.format')} component={formatInput}/>}
        {children}
        <Button
          type="submit"
          label={t('common.download')}
          icon="file_download"
          disabled={disabled || !year || !month}
          dataCy="report-download"
          primary/>
        {shownFailure && (
          <ErrorMessage role="alert" data-cy="report-error" data-failure={shownFailure.kind}>
            {t(shownFailure.text, shownFailure.values)}
          </ErrorMessage>
        )}
      </fieldset>
    </form>
  );
};

ReportForm.propTypes = {
  disabled: PropTypes.bool,
  children: PropTypes.node,
  date: PropTypes.shape({
    year: PropTypes.number,
    month: PropTypes.number,
  }),
  delimiter: PropTypes.string,
  format: PropTypes.string,
  withMonth: PropTypes.bool,
  withDelimiter: PropTypes.bool,
  withFormat: PropTypes.bool,
  setDate: PropTypes.func.isRequired,
  setDelimiter: PropTypes.func,
  setFormat: PropTypes.func,
  generate: PropTypes.func.isRequired,
  failure: PropTypes.oneOfType([
    PropTypes.oneOf(['forbidden', 'invalidDate', 'failed']),
    PropTypes.shape({
      kind: PropTypes.oneOf(['invalidMovements']).isRequired,
      references: PropTypes.arrayOf(PropTypes.string).isRequired,
    }),
  ]),
  dataCy: PropTypes.string,
};


export default ReportForm;
