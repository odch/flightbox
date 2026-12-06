import React, { useState } from 'react';
import Button from './Button';
import Value from './Value';
import Input from './Input';

interface IncrementationFieldProps {
  value?: number;
  minValue?: number;
  onChange?: (event: { target: { value: number } }) => void;
  readOnly?: boolean;
  dataCy?: string;
}

const IncrementationField: React.FC<IncrementationFieldProps> = ({
  value: valueProp,
  minValue = 0,
  onChange,
  readOnly,
  dataCy,
}) => {
  const value = typeof valueProp === 'undefined' ? minValue : valueProp;

  const [editingValue, setEditingValue] = useState<string | null>(null);

  // Hands a value over to the form, at least minValue, and returns it
  const change = (newValue: number) => {
    if (newValue < minValue) newValue = minValue;
    if (typeof onChange === 'function') {
      onChange({ target: { value: newValue } });
    }
    return newValue;
  };

  // What was typed as a number: an empty field means minValue
  const parse = (text: string) => /^\d+$/.test(text) ? parseInt(text, 10) : minValue;

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    e.target.select();
    setEditingValue(e.target.value);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (/^\d*$/.test(e.target.value)) {
      setEditingValue(e.target.value);
    }
  };

  const handleBlur = () => {
    const parsed = parse(editingValue ?? '');
    setEditingValue(null);
    change(parsed);
  };

  // Enter submits the form without leaving the field, so the form would go on
  // with the value from before: hand over what was typed first, as leaving
  // the field does, and show the value handed over while the field has focus
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      setEditingValue(String(change(parse(e.currentTarget.value))));
    }
  };

  if (readOnly === true) {
    return (
      <div>
        <Value>{value}</Value>
      </div>
    );
  }

  return (
    <div>
      <Button type="button" onClick={() => change(value - 1)} data-cy={`${dataCy}-decrement`}>-</Button>
      <Input
        type="text"
        inputMode="numeric"
        value={editingValue !== null ? editingValue : String(value)}
        onFocus={handleFocus}
        onChange={handleChange}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        data-cy={`${dataCy}-input`}
      />
      <Button type="button" onClick={() => change(value + 1)} data-cy={`${dataCy}-increment`}>+</Button>
    </div>
  );
};

export default IncrementationField;
