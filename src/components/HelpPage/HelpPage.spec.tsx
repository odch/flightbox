import React from 'react';
import { renderWithTheme, fireEvent, screen } from '../../../test/renderWithTheme';

jest.mock('react-i18next', () => ({
  withTranslation: () => (Component: any) => {
    const Wrapped = (props: any) => (
      <Component {...props} t={(key: string) => key} />
    );
    Wrapped.displayName = `withTranslation(${Component.displayName || Component.name})`;
    return Wrapped;
  },
  Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../VerticalHeaderLayout', () => ({
  __esModule: true,
  default: ({ children }: any) => <div data-testid="layout">{children}</div>,
}));

jest.mock('../JumpNavigation', () => ({
  __esModule: true,
  default: () => <div data-testid="jump-nav" />,
}));

const origConf = (global as any).__CONF__;

(global as any).__CONF__ = {
  aerodrome: { name: 'Testfield', ICAO: 'LSZT' },
};

import HelpPage from './HelpPage';

describe('<HelpPage>', () => {
  let scrollIntoViewSpy: jest.Mock;
  let originalScrollIntoView: any;

  beforeEach(() => {
    (global as any).__CONF__ = {
      aerodrome: { name: 'Testfield', ICAO: 'LSZT' },
    };
    originalScrollIntoView = (HTMLElement.prototype as any).scrollIntoView;
    scrollIntoViewSpy = jest.fn();
    (HTMLElement.prototype as any).scrollIntoView = scrollIntoViewSpy;
  });

  afterEach(() => {
    (HTMLElement.prototype as any).scrollIntoView = originalScrollIntoView;
    (global as any).__CONF__ = origConf;
  });

  const renderPage = () => renderWithTheme(<HelpPage />);

  it('renders one question item per question in the nav list', () => {
    const { container } = renderPage();
    const items = container.querySelectorAll('ol > li');
    expect(items.length).toBeGreaterThan(0);
  });

  it('scrolls the nth LabeledBox into view when the nth question is clicked', () => {
    const { container } = renderPage();
    const items = container.querySelectorAll('ol > li');
    fireEvent.click(items[2]);
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
  });

  it('calls scrollIntoView each time a question is clicked', () => {
    const { container } = renderPage();
    const items = container.querySelectorAll('ol > li');
    fireEvent.click(items[0]);
    fireEvent.click(items[1]);
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(2);
  });

  describe('notes of the aerodrome', () => {
    const TEXT = 'Fragen zur App?\nTel. 079 123 45 67, support@flugplatz.ch';

    it('loads them when the page opens', () => {
      const loadHelpText = jest.fn();
      renderWithTheme(<HelpPage loadHelpText={loadHelpText} />);

      expect(loadHelpText).toHaveBeenCalledTimes(1);
    });

    it('shows them at the top, with the contacts as links', () => {
      const { container } = renderWithTheme(<HelpPage helpText={TEXT} />);
      const box = container.querySelector('.help-text') as HTMLElement;

      expect(box).not.toBeNull();
      expect(box.textContent).toBe('help.noticeTitle' + TEXT);
      // Above the questions
      expect(box.compareDocumentPosition(container.querySelector('ol') as Node))
        .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(screen.getByRole('link', { name: '079 123 45 67' })).toHaveAttribute('href', 'tel:0791234567');
      expect(screen.getByRole('link', { name: 'support@flugplatz.ch' }))
        .toHaveAttribute('href', 'mailto:support@flugplatz.ch');
    });

    it('are pointed to by the answer about further questions, which scrolls to them', () => {
      const { container } = renderWithTheme(<HelpPage helpText={TEXT} />);

      fireEvent.click(screen.getByRole('button', { name: 'help.a9notice' }));

      expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
      expect(scrollIntoViewSpy.mock.instances[0]).toBe(container.querySelector('.help-text'));
    });

    it('are not shown nor pointed to without a text', () => {
      const { container } = renderWithTheme(<HelpPage helpText={null} />);

      expect(container.querySelector('.help-text')).toBeNull();
      expect(screen.queryByText('help.noticeTitle')).toBeNull();
      expect(screen.queryByRole('button', { name: 'help.a9notice' })).toBeNull();
      expect(screen.getByText('help.a9feedback')).toBeInTheDocument();
    });
  });

  it('scrollIntoView is called on a DOM element (i.e. box ref was captured)', () => {
    const { container } = renderPage();
    const items = container.querySelectorAll('ol > li');
    fireEvent.click(items[0]);
    const calledOn = scrollIntoViewSpy.mock.instances[0];
    expect(calledOn).toBeInstanceOf(HTMLElement);
  });
});
