import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { applyMiddleware, legacy_createStore as createStore } from 'redux';
import { ThemeProvider } from 'styled-components';
import aircraftsReducer from '../modules/settings/aircrafts/reducer';
import * as aircraftActions from '../modules/settings/aircrafts/actions';

// Departures compute no landing fees from the club and the home-base
// aircraft lists, so the departure wizard does not wait for them: it shows
// its page as soon as it is initialized and the lock date is loaded.
//
// Required interface (see ArrivalPageContainer.spec.tsx): the action
// creator `loadAircraftSettingsFailure(type)` in
// src/modules/settings/aircrafts/actions.ts, and
// `data-cy="aircraft-lists-failed"` on the arrival wizard's failure message,
// which the departure wizard never shows.

let mockParams: Record<string, string> = {};

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useParams: () => mockParams,
}));

jest.mock('react-i18next', () => ({
  withTranslation: () => (Component: any) => (props: any) => <Component {...props} t={(key: string) => key}/>,
  Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

// Skips the report sagas (pdfmake needs TextEncoder)
jest.mock('../modules/reports', () => ({
  ...jest.requireActual('../modules/reports/actions'),
  sagas: [],
  default: () => ({}),
}));

jest.mock('../components/VerticalHeaderLayout', () => ({ children }: any) => children);
jest.mock('../components/wizards/Breadcrumbs', () => () => null);
jest.mock('../components/wizards/WizardDialog', () => () => null);

jest.mock('../components/wizards/pages/AircraftPage', () => {
  const React = require('react');
  return { __esModule: true, default: () => React.createElement('div', { 'data-testid': 'aircraft-page' }) };
});
jest.mock('../components/wizards/pages/PilotPage', () => () => null);
jest.mock('../components/wizards/DepartureWizard/pages/PassengerPage', () => () => null);
jest.mock('../components/wizards/DepartureWizard/pages/DepartureArrivalPage', () => () => null);
jest.mock('./DepartureFlightPageContainer', () => () => null);
jest.mock('../components/wizards/DepartureWizard/CommitRequirementsDialog', () => () => null);
jest.mock('../components/wizards/DepartureWizard/Finish', () => () => null);
jest.mock('../components/LocationConfirmationDialog', () => () => null);
jest.mock('../components/PassengerCountConfirmationDialog', () => () => null);

import DeparturePageContainer from './DeparturePageContainer';

const theme: any = {
  colors: { main: '#003863', background: '#fafafa', danger: '#e00f00' },
};

// While `loadAircraftSettingsFailure` is missing, an action no reducer knows
// stands in (the reducer and saga specs require the action creator itself)
const failed = (type: string) => {
  const loadAircraftSettingsFailure = (aircraftActions as any).loadAircraftSettingsFailure;
  return typeof loadAircraftSettingsFailure === 'function'
    ? loadAircraftSettingsFailure(type)
    : { type: 'MISSING_loadAircraftSettingsFailure', payload: { type } };
};

const NEVER_LOADED = aircraftsReducer(undefined, { type: '@@INIT' } as any);

// A store with the real aircraft settings reducer and an initialized wizard
// on its first page
const makeStore = (lockDateLoading = false) => {
  const initialState = {
    auth: { data: { uid: 'u1', email: 'pilot@example.com', admin: false, guest: false } },
    ui: {
      wizard: {
        initialized: true,
        page: 1,
        committed: false,
        values: { type: 'departure', date: '2026-06-01', time: '10:00' },
        commitError: null,
        dialogs: {},
      },
    },
    settings: {
      lockDate: { loading: lockDateLoading, date: null },
      aircrafts: NEVER_LOADED,
    },
  };
  const rootReducer = (state: any = initialState, action: any) => ({
    ...state,
    settings: { ...state.settings, aircrafts: aircraftsReducer(state.settings.aircrafts, action) },
  });
  return createStore(rootReducer, initialState as any, applyMiddleware());
};

const renderWizard = (store: any) => render(
  <Provider store={store}>
    <ThemeProvider theme={theme}>
      <DeparturePageContainer/>
    </ThemeProvider>
  </Provider>
);

const loadingIndicator = () => screen.queryByText('wizard.loading');
const page = () => screen.queryByTestId('aircraft-page');
const failureMessage = (container: HTMLElement) => container.querySelector('[data-cy="aircraft-lists-failed"]');

describe('DeparturePageContainer', () => {
  beforeEach(() => {
    mockParams = {};
    (window as any).scrollTo = jest.fn();
  });

  describe.each([
    ['a new departure', {}],
    ['an existing departure', { key: '-departure1' }],
    ['a departure from an arrival', { arrivalKey: '-arrival1' }],
    ['a departure from a detection', { detectionDate: '2026-07-14', detectionRowId: 'd_x' }],
  ])('opening %s', (_name, params) => {
    beforeEach(() => {
      mockParams = params;
    });

    it('shows the page while the aircraft lists are missing', () => {
      renderWizard(makeStore());

      expect(page()).not.toBeNull();
      expect(loadingIndicator()).toBeNull();
    });
  });

  it('shows the loading indicator while the lock date loads', () => {
    renderWizard(makeStore(true));

    expect(loadingIndicator()).not.toBeNull();
    expect(page()).toBeNull();
  });

  it('keeps showing the page and no message when the aircraft lists fail to load', () => {
    const store = makeStore();
    const { container } = renderWizard(store);

    act(() => {
      store.dispatch(failed('club'));
      store.dispatch(failed('homeBase'));
    });

    expect(page()).not.toBeNull();
    expect(failureMessage(container)).toBeNull();
  });
});
