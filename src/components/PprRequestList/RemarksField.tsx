import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';

// The longest remarks of an answer, as on the server (MAX_LENGTHS.reviewRemarks
// in functions/ppr/domain/pprRequest.js): the information for pilots of an
// approval, with room for what an admin adds
export const MAX_REVIEW_REMARKS_LENGTH = 1500;

// The count shows from here on, before the limit stops the typing
const SHOW_LENGTH_FROM = MAX_REVIEW_REMARKS_LENGTH - 300;

// Room for its lines and one more, e.g. for the information for pilots an
// approval starts with: from 3 to 12 rows, then it scrolls
const rowsFor = (value: string) => Math.min(Math.max(value.split('\n').length, 2), 11) + 1;

const Label = styled.label`
  display: block;
  margin-bottom: 0.25em;
  color: #666;
  font-size: 0.9em;
`;

const Input = styled.textarea`
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-height: 60px;
  padding: 0.5em;
  margin-bottom: 0.5em;
  border: 1px solid #ccc;
  border-radius: 4px;
  font-family: inherit;
  font-size: 0.9em;
  resize: vertical;
`;

const Length = styled.div`
  margin: -0.25em 0 0.5em 0;
  color: #666;
  font-size: 0.8em;
  text-align: right;
`;

interface RemarksFieldProps {
  value: string;
  onChange: (value: string) => void;
  // Shown above it, also when it is filled in
  label: string;
  // Focused when it appears, on the admin's click that opens it
  autoFocus?: boolean;
  dataCy: string;
}

/**
 * The remarks of an answer or a revocation, which the pilot gets by email.
 * As long as the server takes them; how long they are shows near the limit.
 */
const RemarksField = ({ value, onChange, label, autoFocus, dataCy }: RemarksFieldProps) => {
  const { t } = useTranslation();
  const inputId = useId();
  const lengthId = useId();
  const showLength = value.length >= SHOW_LENGTH_FROM;
  return (
    <>
      <Label htmlFor={inputId}>{label}</Label>
      <Input
        id={inputId}
        rows={rowsFor(value)}
        autoFocus={autoFocus}
        aria-describedby={showLength ? lengthId : undefined}
        value={value}
        maxLength={MAX_REVIEW_REMARKS_LENGTH}
        onChange={e => onChange(e.target.value)}
        data-cy={dataCy}
      />
      {showLength && (
        <Length id={lengthId} data-cy={`${dataCy}-length`}>
          {t('ppr.remarksLength', { length: value.length, max: MAX_REVIEW_REMARKS_LENGTH })}
        </Length>
      )}
    </>
  );
};

export default RemarksField;
