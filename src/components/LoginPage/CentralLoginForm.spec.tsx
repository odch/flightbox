import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider } from 'styled-components';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../MaterialIcon', () => () => null);

// The button of the guest session, with the label it is given
jest.mock('../../containers/GuestTokenLoginContainer', () => ({ label, secondary }: any) => (
  <button type="button" data-testid="guest-login" data-secondary={String(!!secondary)}>{label}</button>
));

import CentralLoginForm from './CentralLoginForm';

const theme: any = {
  colors: { main: '#003863', background: '#fafafa', danger: '#e00f00' },
};

// The token of the guest access, from the link
const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e';

const renderForm = (props: object = {}) => {
  const signIn = jest.fn();
  render(
    <ThemeProvider theme={theme}>
      <CentralLoginForm failure={false} signIn={signIn} {...props}/>
    </ThemeProvider>
  );
  return signIn;
};

describe('CentralLoginForm', () => {
  it('says what the account is for and sends the visitor to the login', () => {
    const signIn = renderForm();

    expect(screen.getByText('login.centralText')).toBeTruthy();
    expect(screen.getByText('login.centralHint')).toBeTruthy();
    expect(screen.queryByTestId('guest-login')).toBeNull();
    expect(screen.queryByText('login.failure')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'login.loginButton' }));
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it('asks for no e-mail address and offers no passkey of its own', () => {
    renderForm();

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText('login.signInWithPasskey')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('shows a failed sign-in', () => {
    renderForm({ failure: true });
    expect(screen.getByText('login.failure')).toBeTruthy();
  });

  it('offers the guest session below where the link carries the guest access token', () => {
    renderForm({ queryToken: TOKEN });

    expect(screen.getByRole('button', { name: 'login.loginButton' })).toBeTruthy();
    expect(screen.getByText('login.or')).toBeTruthy();
    expect(screen.getByTestId('guest-login').textContent).toBe('login.continueAsGuest');
    expect(screen.getByTestId('guest-login')).toHaveAttribute('data-secondary', 'true');
    expect(screen.getByText('login.centralGuestHint')).toBeTruthy();
  });

  it('offers only the guest session on a guest-only link', () => {
    renderForm({ queryToken: TOKEN, guestOnly: true });

    expect(screen.queryByRole('button', { name: 'login.loginButton' })).toBeNull();
    expect(screen.queryByText('login.centralText')).toBeNull();
    expect(screen.getByTestId('guest-login')).toHaveAttribute('data-secondary', 'false');
  });

  describe('the login of a PPR request', () => {
    it('leaves what PPR is to the page and says what each way offers for it', () => {
      renderForm({ ppr: true, queryToken: TOKEN });

      expect(screen.queryByText('login.centralText')).toBeNull();
      expect(screen.getByText('ppr.login.emailHint')).toBeTruthy();
      expect(screen.getByText('ppr.login.guestHint')).toBeTruthy();
      expect(screen.getByTestId('guest-login').textContent).toBe('login.continueAsGuest');
    });
  });
});
