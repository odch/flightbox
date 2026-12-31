import React from 'react';
import { renderWithTheme } from '../../../test/renderWithTheme';
import StatusBarFill from './StatusBarFill';

const renderedStyle = (color?: string) => {
  const { container } = renderWithTheme(<StatusBarFill $color={color}/>);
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
    });

    it('is white like the pages', () => {
      expect(renderedStyle().backgroundColor).toBe('rgb(255, 255, 255)');
    });

    it('takes another colour, e.g. for a coloured header', () => {
      expect(renderedStyle('#fafafa').backgroundColor).toBe('rgb(250, 250, 250)');
    });

    it('is hidden outside the installed app', () => {
      expect(renderedStyle().display).toBe('none');
    });

    it('lets taps through to the page', () => {
      expect(renderedStyle().pointerEvents).toBe('none');
    });
  });
});
