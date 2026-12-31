import React from 'react';
import { renderWithTheme } from '../../../test/renderWithTheme';
import StatusBarFill from './StatusBarFill';

const renderedStyle = () => {
  const { container } = renderWithTheme(<StatusBarFill/>);
  return window.getComputedStyle(container.firstElementChild as Element);
};

describe('components', () => {
  describe('StatusBarFill', () => {
    it('is what WebKit takes the status bar colour from', () => {
      const style = renderedStyle();
      expect(style.position).toBe('fixed');
      expect(style.top).toBe('0px');
      expect(style.left).toBe('0px');
      expect(style.right).toBe('0px');
      expect(parseInt(style.height)).toBeGreaterThan(10);
      expect(style.backgroundColor).toBe('rgb(250, 250, 250)');
    });

    it('is hidden outside the installed app', () => {
      expect(renderedStyle().display).toBe('none');
    });

    it('lets taps through to the page', () => {
      expect(renderedStyle().pointerEvents).toBe('none');
    });
  });
});
