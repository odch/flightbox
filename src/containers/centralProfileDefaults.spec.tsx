// The profile's e-mail address in the other forms, at an instance that takes
// the pilot app's profile over: a default there, in place of which the pilot
// can enter another one. Locked it is in «Profil» alone
// (centralProfileFlow.spec.tsx).

import React from 'react';
import userEvent from '@testing-library/user-event';
import {renderWithTheme} from '../../test/renderWithTheme';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key}),
  withTranslation: () => (Component: any) => Component,
  Trans: ({i18nKey}: {i18nKey: string}) => <>{i18nKey}</>,
  initReactI18next: {type: '3rdParty', init: () => undefined},
}));
jest.mock('./AircraftDropdownContainer', () => ({__esModule: true, default: () => null}));
jest.mock('../components/VerticalHeaderLayout', () => ({__esModule: true, default: ({children}: any) => <>{children}</>}));

const PROFILE = {firstname: 'Erik', lastname: 'Meier', phone: '+41 79 000 00 00', email: 'pilot@example.com'};
const ignore = () => undefined;

// Each form as its page shows it with the profile's values. Loaded once
// __CONF__ is there, which some of their modules read at their start.
const FORMS: [string, () => React.ReactElement][] = [
  ['a message', () => {
    const MessagePage = require('../components/MessagePage').default;
    return (
      <MessagePage
        profile={PROFILE}
        auth={{email: PROFILE.email}}
        sent={false}
        commitFailed={false}
        saveMessage={ignore}
        resetMessageForm={ignore}
        confirmSaveMessageSuccess={ignore}
      />
    );
  }],
  ['a movement', () => {
    const PilotPage = require('../components/wizards/pages/PilotPage').default;
    return <PilotPage formValues={PROFILE} isAdmin={false} isGuest={false} onSubmit={ignore} previousPage={ignore} cancel={ignore}/>;
  }],
  ['a PPR request without login', () => {
    const PprRequestForm = require('../components/PprRequestForm').default;
    return (
      <PprRequestForm
        withoutLogin
        initialValues={PROFILE}
        submitting={false}
        submitted={false}
        commitFailed={false}
        initPprForm={ignore}
        resetPprForm={ignore}
        dismissPprSubmitFailure={ignore}
        onSubmit={ignore}
      />
    );
  }],
];

describe('the profile\'s e-mail address outside «Profil», with the central login', () => {
  beforeAll(() => {
    (global as any).__CONF__ = {
      aerodrome: {name: 'Bad Ragaz', ICAO: 'LSZE', runways: {}, departureRoutes: {}, arrivalRoutes: {}},
      enabledFlightTypes: {0: 'private'},
    };
    (global as any).__CENTRAL_SIGN_IN__ = {
      issuer: 'https://app.example.ch',
      jwksUri: 'https://app.example.ch/oidc/jwks',
      clientId: 'flightbox-web-lsze-test',
      redirectUri: `${window.location.origin}/central-sign-in`,
      profileUrl: 'https://app.example.ch/flightbox/profile',
    };
  });

  afterAll(() => {
    delete (global as any).__CONF__;
    delete (global as any).__CENTRAL_SIGN_IN__;
  });

  it.each(FORMS)('is the default of %s, and the pilot can enter another one', async (_, form) => {
    const {container} = renderWithTheme(form());
    const field = container.querySelector('[data-cy="email"]')!;
    expect(field).toHaveValue('pilot@example.com');

    const user = userEvent.setup();
    await user.clear(field);
    await user.type(field, 'erik@example.org');
    expect(field).toHaveValue('erik@example.org');
  });
});
