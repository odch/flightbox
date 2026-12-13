import React from 'react';
import {Provider} from 'react-redux';
import {createStore} from 'redux';
import {renderWithTheme} from '../../../test/renderWithTheme';
import DepartureFlightPage from './DepartureWizard/pages/FlightPage';
import ArrivalFlightPage from './ArrivalWizard/pages/FlightPage';

// The notice on saving a new movement: for every sign-in (also a pilot's
// own, who may have skipped the login page), only where the aerodrome
// links a privacy policy.
const URL = 'https://lsxy.ch/datenschutz';

jest.mock('./validate', () => () => () => ({}));

const options = [{label: 'Privat', value: 'private'}];
const common = {
  previousPage: jest.fn(),
  onSubmit: jest.fn(),
  cancel: jest.fn(),
  flightTypes: options,
  runways: options,
  hiddenFields: [],
};

const departure = (formValues: object, privacyPolicyUrl: string | null) => renderWithTheme(
  <DepartureFlightPage {...common} departureRoutes={options} formValues={formValues}
    privacyPolicyUrl={privacyPolicyUrl}/>
);

const arrival = (formValues: object, privacyPolicyUrl: string | null) => {
  const store = createStore(() => ({
    auth: {data: {uid: 'pilot-uid', guest: false, kiosk: false}},
    settings: {aircrafts: {club: {}, homeBase: {}}, privacyPolicyUrl: {url: privacyPolicyUrl}},
  }));
  return renderWithTheme(
    <Provider store={store}>
      <ArrivalFlightPage {...common} arrivalRoutes={options} formValues={formValues}/>
    </Provider>
  );
};

describe.each([
  ['departure', departure],
  ['arrival', arrival],
])('%s flight page', (_, renderPage) => {
  it('notes the privacy policy on saving a new movement', () => {
    const {getByText} = renderPage({}, URL);

    expect(getByText('Datenschutzerklärung')).toHaveAttribute('href', URL);
  });

  it('notes nothing where the aerodrome links no privacy policy', () => {
    const {queryByText} = renderPage({}, null);

    expect(queryByText('Datenschutzerklärung')).toBeNull();
  });

  it('notes nothing when changing a saved movement', () => {
    const {queryByText} = renderPage({key: '-Nabc'}, URL);

    expect(queryByText('Datenschutzerklärung')).toBeNull();
  });
});
