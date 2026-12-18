import React from 'react';
import { render } from '@testing-library/react';
import { ThemeProvider } from 'styled-components';
import de from '../../locales/de.json';
import en from '../../locales/en.json';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import TruncatedInfo from './TruncatedInfo';

const theme: any = {
  colors: { main: '#003863', background: '#fafafa', danger: '#e00f00' },
};

describe('<TruncatedInfo>', () => {
  it('shows the note of a cut period', () => {
    const { getByText } = render(
      <ThemeProvider theme={theme}><TruncatedInfo /></ThemeProvider>
    );
    expect(getByText('movement.listTruncated')).toBeTruthy();
  });

  it('has the text in German and English', () => {
    expect((de as any).movement.listTruncated).toEqual(
      'Der Zeitraum enthält mehr Bewegungen, als angezeigt werden können; '
      + 'es werden nur die neuesten angezeigt. Bitte den Zeitraum einschränken.'
    );
    expect((en as any).movement.listTruncated).toEqual(
      'The period holds more movements than can be shown; only the newest are shown. '
      + 'Please narrow the period.'
    );
  });
});
