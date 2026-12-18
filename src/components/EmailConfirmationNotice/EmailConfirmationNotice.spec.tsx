import React from 'react';
import { renderWithTheme, screen, fireEvent } from '../../../test/renderWithTheme';
import EmailConfirmationNotice from './EmailConfirmationNotice';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../MaterialIcon', () => {
  const React = require('react');
  return function MockMaterialIcon({ icon }: { icon: string }) {
    return <span data-testid={`icon-${icon}`} />;
  };
});

describe('EmailConfirmationNotice', () => {
  it('renders nothing when the address needs no confirmation', () => {
    const { container } = renderWithTheme(
      <EmailConfirmationNotice show={false} confirmEmailWithCode={jest.fn()}/>
    );
    expect(container.firstChild).toBeNull();
  });

  // Without a verified address the movement list stays empty and saving a
  // movement is refused: the notice says why and how to fix it
  it('tells why and confirms the address with a code on request', () => {
    const confirmEmailWithCode = jest.fn();
    renderWithTheme(<EmailConfirmationNotice show confirmEmailWithCode={confirmEmailWithCode}/>);
    expect(screen.getByText('emailConfirmation.text')).toBeInTheDocument();
    expect(confirmEmailWithCode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('emailConfirmation.button'));
    expect(confirmEmailWithCode).toHaveBeenCalledTimes(1);
  });
});
