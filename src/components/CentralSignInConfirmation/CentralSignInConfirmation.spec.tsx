import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: ({ i18nKey, values }: { i18nKey: string; values: { email: string } }) => `${i18nKey}:${values.email}`,
}));

jest.mock('../MaterialIcon', () => () => null);
jest.mock('../Logo', () => () => <img alt="logo"/>);
jest.mock('../LanguageSwitch', () => () => <div/>);

import CentralSignInConfirmation from './CentralSignInConfirmation';

const theme: any = {
  colors: { main: '#003863', background: '#fafafa', danger: '#e00f00' },
};

const renderConfirmation = () => {
  const confirm = jest.fn();
  const decline = jest.fn();
  render(
    <ThemeProvider theme={theme}>
      <MemoryRouter>
        <CentralSignInConfirmation email="pilot@example.com" confirm={confirm} decline={decline}/>
      </MemoryRouter>
    </ThemeProvider>
  );
  return { confirm, decline };
};

describe('CentralSignInConfirmation', () => {
  beforeEach(() => {
    (global as any).__CONF__ = { aerodrome: { name: 'Bad Ragaz' } };
  });

  afterEach(() => {
    delete (global as any).__CONF__;
  });

  it('names the address the visitor would be signed in as', () => {
    renderConfirmation();
    expect(screen.getByText('Bad Ragaz')).toBeTruthy();
    expect(screen.getByText('login.centralConfirmText:pilot@example.com')).toBeTruthy();
    expect(screen.getByText('login.centralConfirmHint')).toBeTruthy();
  });

  it('continues or declines on the visitor\'s answer only', () => {
    const { confirm, decline } = renderConfirmation();
    expect(confirm).not.toHaveBeenCalled();
    expect(decline).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('login.centralConfirmButton'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(decline).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('login.cancelButton'));
    expect(decline).toHaveBeenCalledTimes(1);
  });
});
