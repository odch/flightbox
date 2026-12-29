import React from 'react';
import { renderWithTheme } from '../../../test/renderWithTheme';
import PrivacyPolicy from './PrivacyPolicy';
import { privacyPolicyFacts } from './facts';

const details = {
  operator: 'AeroClub Muster',
  address: 'Flugplatz 1\n3368 Bleienbach',
  email: 'datenschutz@example.ch',
  customs: false,
  additions: null,
  textVersion: 1,
};

const facts = {
  aerodromeName: 'Langenthal',
  personalLogins: true,
  flightboxAccount: true,
  firebaseAuth: false,
  ppr: false,
  members: false,
  invoices: false,
  stripe: false,
};

const textOf = (props = {}) => renderWithTheme(
  <PrivacyPolicy details={details} facts={facts} retention={{ movements: 730, messages: 90, ppr: null }} {...props}/>
).container.textContent;

describe('PrivacyPolicy', () => {
  it('leaves out what the aerodrome does not use', () => {
    const text = textOf();

    expect(text).toContain('AeroClub Muster');
    ['Customs', 'PPR', 'Stripe', 'Mitglied', 'Rechnungsempfänger', 'Firebase Authentication', 'Weitere Angaben']
      .forEach(part => expect(text).not.toContain(part));
  });

  it('describes what the aerodrome uses', () => {
    const text = textOf({
      details: { ...details, customs: true, additions: 'Wir führen eine Statistik.' },
      facts: { ...facts, ppr: true, members: true, invoices: true, stripe: true },
      retention: { movements: 730, messages: 90, ppr: 365 },
    });

    ['Datenschutzerklärung für Flightbox und Customs', 'PPR-Anfragen: 1 Jahr nach dem geplanten Flug', 'Stripe',
      'Mitgliedernummer', 'Immatrikulation, Rechnungsempfänger und', 'an die zuständigen Behörden weiter', 'Anmeldung bei Customs', 'Wir führen eine Statistik.']
      .forEach(part => expect(text).toContain(part));
  });

  it('tells the retention periods', () => {
    const text = textOf();
    expect(text).toContain('Abflüge und Ankünfte: 2 Jahre.');
    expect(text).toContain('Nachrichten: 90 Tage');
  });

  it('tells who sees the movements', () => {
    expect(textOf()).toContain('nur Ihre eigenen Flüge');
    expect(textOf({ facts: { ...facts, personalLogins: false } })).toContain('sieht in der Bewegungsliste alle Flüge');
  });

  it('numbers the sections without a gap', () => {
    const { container } = renderWithTheme(
      <PrivacyPolicy details={details} facts={facts} retention={{ movements: 1, messages: 1, ppr: null }}/>
    );
    const numbers = Array.from(container.querySelectorAll('h2')).map(h2 => parseInt(h2.textContent || '', 10));
    expect(numbers).toEqual(numbers.map((_, i) => i + 1));
  });
});

describe('privacyPolicyFacts', () => {
  const conf = (values: object) => ({ aerodrome: { name: 'Langenthal' }, ...values }) as unknown as FlightboxConf;

  it('reads the features of the project', () => {
    expect(privacyPolicyFacts(conf({
      loginForm: 'email', firebaseAuth: false, ppr: true, memberManagement: true, paymentMethods: ['cash', 'invoice', 'checkout'],
    }))).toMatchObject({
      aerodromeName: 'Langenthal', personalLogins: true, firebaseAuth: false, ppr: true, members: true, invoices: true, stripe: true,
    });
  });

  it('knows card payments whether listed by name or with a condition', () => {
    expect(privacyPolicyFacts(conf({ paymentMethods: [{ name: 'card', authCondition: 'kiosk' }] })).stripe).toBe(true);
    expect(privacyPolicyFacts(conf({ paymentMethods: ['card_external', 'twint_external'] })).stripe).toBe(false);
  });

  it('assumes shared logins and Firebase Authentication unless configured otherwise', () => {
    expect(privacyPolicyFacts(conf({ loginForm: 'usernamePassword' })))
      .toMatchObject({ personalLogins: false, firebaseAuth: true, ppr: false, members: false });
  });
});
