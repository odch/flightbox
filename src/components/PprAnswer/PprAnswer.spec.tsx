import React from 'react';
import { renderWithTheme, screen } from '../../../test/renderWithTheme';
import PprAnswer from './PprAnswer';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('PprAnswer', () => {
  // Automatic or by an admin, as in the emails
  it('shows the information for pilots of an approval, in green', () => {
    renderWithTheme(<PprAnswer status="approved" remarks="Runway 05/23" dataCy="answer"/>);

    const box = screen.getByText('Runway 05/23', { exact: false });
    expect(box).toHaveTextContent('ppr.pilotInfoRunway 05/23');
    expect(box).toHaveAttribute('data-cy', 'answer');
    expect(box).toHaveStyle('border-left: 3px solid #28a745');
  });


  it.each(['rejected', 'revoked'])('shows the reason of a %s request, in red', status => {
    renderWithTheme(<PprAnswer status={status} remarks="Runway works"/>);

    const box = screen.getByText('Runway works', { exact: false });
    expect(box).toHaveTextContent('ppr.reasonRunway works');
    expect(box).toHaveStyle('border-left: 3px solid #dc3545');
  });

  it('shows the information for a request that waits for an admin, in the main colour', () => {
    renderWithTheme(<PprAnswer status="pending" remarks="Call 079 000 00 00"/>);

    const box = screen.getByText('Call 079 000 00 00', { exact: false });
    expect(box).toHaveTextContent('ppr.pilotInfoCall 079 000 00 00');
    expect(box).toHaveStyle('border-left: 3px solid #003863');
  });

  it('keeps the line breaks of the answer', () => {
    renderWithTheme(<PprAnswer status="approved" remarks={'Runway 05/23\nFee CHF 20'}/>);
    expect(screen.getByText('Runway 05/23', { exact: false })).toHaveStyle('white-space: pre-line');
  });
});
