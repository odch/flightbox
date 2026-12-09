import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent} from '../../../test/renderWithTheme';
import FilterBar from './FilterBar';

describe('OperatorCheck', () => {
  describe('FilterBar', () => {
    const counts = {open: 3, in_clarification: 1, done: 5, matching: 7, all: 16};

    it('shows the filters with their counts', () => {
      renderWithTheme(<FilterBar filter="open" counts={counts} onChange={jest.fn()}/>);
      expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
        'Offen (3)',
        'In Abklärung (1)',
        'Erledigt (5)',
        'Übereinstimmend (7)',
        'Alle',
      ]);
      expect(screen.getByText('Offen (3)').closest('button')).toHaveAttribute('data-cy', 'operator-check-filter-open');
    });

    it('reports the chosen filter', () => {
      const onChange = jest.fn();
      renderWithTheme(<FilterBar filter="open" counts={counts} onChange={onChange}/>);
      fireEvent.click(screen.getByText('In Abklärung (1)'));
      expect(onChange).toHaveBeenCalledWith('in_clarification');
    });
  });
});
