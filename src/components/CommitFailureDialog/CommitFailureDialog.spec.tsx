import React from 'react';
import { renderWithTheme, screen, fireEvent } from '../../../test/renderWithTheme';
import CommitFailureDialog from './CommitFailureDialog';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const element = (dataCy: string) => document.querySelector(`[data-cy=${dataCy}]`) as HTMLElement | null;

describe('components', () => {
  describe('CommitFailureDialog', () => {
    it('shows the generic message without a hint', () => {
      renderWithTheme(<CommitFailureDialog onClose={jest.fn()} errorMsg="Save failed"/>);

      expect(screen.getByText('commitFailure.heading')).toBeTruthy();
      expect(element('commit-failure-message')!.textContent).toBe('commitFailure.message');
      expect(screen.getByText('Save failed')).toBeTruthy();
      expect(element('commit-failure-fields')).toBeNull();
    });

    it('shows the hint instead of the generic message', () => {
      renderWithTheme(
        <CommitFailureDialog
          onClose={jest.fn()}
          hint="It is not known whether the movement was saved."
          errorMsg="Network error"
        />
      );

      expect(element('commit-failure-message')!.textContent)
        .toBe('It is not known whether the movement was saved.');
      expect(screen.queryByText('commitFailure.message')).toBeNull();
      expect(screen.getByText('Network error')).toBeTruthy();
    });

    it('lists the fields', () => {
      renderWithTheme(
        <CommitFailureDialog
          onClose={jest.fn()}
          hint="These entries were not accepted:"
          fields={['Runway help', 'Flight type help']}
          errorMsg="Validation failed: runway, flightType"
        />
      );

      const list = element('commit-failure-fields')!;
      expect(list.tagName).toBe('UL');
      expect(Array.from(list.querySelectorAll('li')).map(item => item.textContent))
        .toEqual(['Runway help', 'Flight type help']);
      expect(screen.getByText('Validation failed: runway, flightType')).toBeTruthy();
    });

    it('shows no list for an empty list of fields', () => {
      renderWithTheme(<CommitFailureDialog onClose={jest.fn()} fields={[]} errorMsg="Save failed"/>);

      expect(element('commit-failure-fields')).toBeNull();
    });

    it('shows the hint and the fields before the technical message', () => {
      renderWithTheme(
        <CommitFailureDialog
          onClose={jest.fn()}
          hint="Hint"
          fields={['Field help']}
          errorMsg="Technical"
        />
      );

      const message = element('commit-failure-message')!;
      const fields = element('commit-failure-fields')!;
      const technical = screen.getByText('Technical');
      expect(message.compareDocumentPosition(fields) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(fields.compareDocumentPosition(technical) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('closes on the button and on a click outside', () => {
      const onClose = jest.fn();
      renderWithTheme(<CommitFailureDialog onClose={onClose} errorMsg="Save failed"/>);

      fireEvent.click(element('commit-failure-close')!);

      expect(onClose).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTestId('modal-mask'));

      expect(onClose).toHaveBeenCalledTimes(2);
    });
  });
});
