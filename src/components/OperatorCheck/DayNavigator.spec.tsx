import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent, within} from '../../../test/renderWithTheme';
import DayNavigator from './DayNavigator';

describe('OperatorCheck', () => {
  describe('DayNavigator', () => {
    it('moves one day back and forth', () => {
      const onChange = jest.fn();
      renderWithTheme(<DayNavigator date="2026-03-28" onChange={onChange} today="2026-07-14"/>);

      fireEvent.click(screen.getByRole('button', {name: /Vorheriger Tag/}));
      expect(onChange).toHaveBeenLastCalledWith('2026-03-27');
      // across the change to summer time
      fireEvent.click(screen.getByRole('button', {name: /Nächster Tag/}));
      expect(onChange).toHaveBeenLastCalledWith('2026-03-29');
    });

    it('disables the next day from today on', () => {
      renderWithTheme(<DayNavigator date="2026-07-14" onChange={jest.fn()} today="2026-07-14"/>);
      expect(screen.getByRole('button', {name: /Nächster Tag/})).toBeDisabled();
      expect(screen.getByRole('button', {name: /Vorheriger Tag/})).not.toBeDisabled();
    });

    it('shows the date with its weekday', () => {
      renderWithTheme(<DayNavigator date="2026-07-13" onChange={jest.fn()} today="2026-07-14"/>);
      expect(screen.getByText('Mo, 13.07.2026')).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /Nächster Tag/})).not.toBeDisabled();
    });

    it('chooses a day in the calendar', () => {
      const onChange = jest.fn();
      renderWithTheme(<DayNavigator date="2026-07-13" onChange={onChange} today="2026-07-14"/>);
      expect(screen.queryByRole('grid')).toBeNull();

      fireEvent.click(screen.getByRole('button', {name: /13\.07\.2026/}));
      fireEvent.click(within(screen.getByRole('grid')).getByText('8'));

      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith('2026-07-08');
      expect(screen.queryByRole('grid')).toBeNull();
    });
  });
});
