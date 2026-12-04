import React from 'react';
import {renderWithTheme, screen} from '../../../test/renderWithTheme';
import ContactText from './ContactText';

describe('<ContactText>', () => {
  it('shows the text with its e-mail addresses and phone numbers as links', () => {
    const {container} = renderWithTheme(
      <ContactText text={'Fragen zur App?\nTel. 079 123 45 67 oder support@flugplatz.ch'}/>
    );

    expect(container.textContent).toBe('Fragen zur App?\nTel. 079 123 45 67 oder support@flugplatz.ch');
    expect(screen.getByRole('link', {name: '079 123 45 67'})).toHaveAttribute('href', 'tel:0791234567');
    expect(screen.getByRole('link', {name: 'support@flugplatz.ch'}))
      .toHaveAttribute('href', 'mailto:support@flugplatz.ch');
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('keeps the line breaks as typed', () => {
    const {container} = renderWithTheme(<ContactText text={'Erste Zeile\nZweite Zeile'}/>);

    expect(getComputedStyle(container.firstChild as Element).whiteSpace).toBe('pre-line');
  });

  it('shows a text without contacts without links', () => {
    renderWithTheme(<ContactText text="Willkommen!"/>);

    expect(screen.getByText('Willkommen!')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
