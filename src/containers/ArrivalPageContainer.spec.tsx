import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { applyMiddleware, legacy_createStore as createStore } from 'redux';
import { ThemeProvider } from 'styled-components';
import aircraftsReducer from '../modules/settings/aircrafts/reducer';
import * as aircraftActions from '../modules/settings/aircrafts/actions';

// The arrival wizard computes the landing fees from the club and the
// home-base aircraft lists (state.settings.aircrafts.club / .homeBase), so
// it shows its pages only once both lists are in the store.
//
// Required interface for the implementer:
// - the action creator `loadAircraftSettingsFailure(type)` in
//   src/modules/settings/aircrafts/actions.ts: loading the list `type`
//   ('club' or 'homeBase') failed. How the reducer records it is free: these
//   tests run the real aircraft settings reducer and only look at what the
//   wizard shows.
// - `data-cy="aircraft-lists-failed"` on the message that the aircraft lists
//   could not be loaded, `data-cy="aircraft-lists-retry"` on the button that
//   loads them again. The texts go through i18n (de.json/en.json); the tests
//   assert by data-cy, not by text, so the wording is free.
// - While waiting for the lists the wizard shows its usual loading
//   indicator (`wizard.loading`).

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
jest.mock('../components/wizards/ArrivalWizard/pages/PassengerPage', () => () => null);
jest.mock('../components/wizards/ArrivalWizard/pages/DepartureArrivalPage', () => () => null);
jest.mock('./ArrivalFlightPageContainer', () => () => null);
jest.mock('./ArrivalFinishContainer', () => () => null);
jest.mock('../components/LocationConfirmationDialog', () => () => null);
jest.mock('../components/PassengerCountConfirmationDialog', () => () => null);

import ArrivalPageContainer from './ArrivalPageContainer';

const theme: any = {
  colors: { main: '#003863', background: '#fafafa', danger: '#e00f00' },
};

const CLUB = { HBKOF: true };
const HOME_BASE = { HBABC: true };

const loaded = (type: string, aircrafts: Record<string, boolean>) =>
  aircraftActions.loadAircraftSettingsSuccess(type, aircrafts);
// While `loadAircraftSettingsFailure` is missing, an action no reducer knows
// stands in, so that these tests fail on what the wizard shows; the
// reducer and saga specs require the action creator itself.
const failed = (type: string) => {
  const loadAircraftSettingsFailure = (aircraftActions as any).loadAircraftSettingsFailure;
  return typeof loadAircraftSettingsFailure === 'function'
    ? loadAircraftSettingsFailure(type)
    : { type: 'MISSING_loadAircraftSettingsFailure', payload: { type } };
};

const NEVER_LOADED = aircraftsReducer(undefined, { type: '@@INIT' } as any);
const BOTH_LOADED = [loaded('club', CLUB), loaded('homeBase', HOME_BASE)]
  .reduce((state, action) => aircraftsReducer(state, action), NEVER_LOADED);

// A store with the real aircraft settings reducer, an initialized wizard on
// its first page and a loaded lock date; it records the dispatched actions
const makeStore = (aircrafts: any = NEVER_LOADED) => {
  const dispatched: any[] = [];
  const initialState = {
    auth: { data: { uid: 'u1', email: 'pilot@example.com', admin: false, guest: false } },
    ui: {
      wizard: {
        initialized: true,
        page: 1,
        committed: false,
        values: { type: 'arrival', date: '2026-06-01', time: '10:00' },
        commitError: null,
        dialogs: {},
      },
    },
    settings: {
      lockDate: { loading: false, date: null },
      aircrafts,
    },
  };
  const rootReducer = (state: any = initialState, action: any) => ({
    ...state,
    settings: { ...state.settings, aircrafts: aircraftsReducer(state.settings.aircrafts, action) },
  });
  const record = () => (next: any) => (action: any) => {
    dispatched.push(action);
    return next(action);
  };
  const store = createStore(rootReducer, initialState as any, applyMiddleware(record));
  return { store, dispatched };
};

const renderWizard = (store: any) => render(
  <Provider store={store}>
    <ThemeProvider theme={theme}>
      <ArrivalPageContainer/>
    </ThemeProvider>
  </Provider>
);

const dispatch = (store: any, ...actions: any[]) => act(() => {
  actions.forEach(action => store.dispatch(action));
});

const loadingIndicator = () => screen.queryByText('wizard.loading');
const page = () => screen.queryByTestId('aircraft-page');
const failureMessage = (container: HTMLElement) => container.querySelector('[data-cy="aircraft-lists-failed"]');
const retryButton = (container: HTMLElement) => container.querySelector('[data-cy="aircraft-lists-retry"]');
const clickRetry = (container: HTMLElement) => {
  const button = retryButton(container);
  expect(button).not.toBeNull();
  fireEvent.click(button as Element);
};

describe('ArrivalPageContainer', () => {
  beforeEach(() => {
    mockParams = {};
    (window as any).scrollTo = jest.fn();
  });

  describe.each([
    ['a new arrival', {}],
    ['an existing arrival', { key: '-arrival1' }],
    ['an arrival from a departure', { departureKey: '-departure1' }],
    ['an arrival from a detection', { detectionDate: '2026-07-14', detectionRowId: 'd_x' }],
  ])('opening %s', (_name, params) => {
    beforeEach(() => {
      mockParams = params;
    });

    it('shows the loading indicator instead of the page while both aircraft lists are missing', () => {
      const { store } = makeStore();
      const { container } = renderWizard(store);

      expect(loadingIndicator()).not.toBeNull();
      expect(page()).toBeNull();
      expect(failureMessage(container)).toBeNull();
    });

    it('shows the loading indicator while one aircraft list is still missing', () => {
      const { store } = makeStore();
      renderWizard(store);

      dispatch(store, loaded('homeBase', HOME_BASE));

      expect(loadingIndicator()).not.toBeNull();
      expect(page()).toBeNull();
    });

    it('shows the page once both aircraft lists have arrived', () => {
      const { store } = makeStore();
      renderWizard(store);

      dispatch(store, loaded('club', CLUB), loaded('homeBase', HOME_BASE));

      expect(page()).not.toBeNull();
      expect(loadingIndicator()).toBeNull();
    });
  });

  it('shows the page at once with aircraft lists loaded before', () => {
    const { store } = makeStore(BOTH_LOADED);
    renderWizard(store);

    expect(page()).not.toBeNull();
    expect(loadingIndicator()).toBeNull();
  });

  it('shows the page with empty aircraft lists', () => {
    const { store } = makeStore();
    renderWizard(store);

    dispatch(store, loaded('club', {}), loaded('homeBase', {}));

    expect(page()).not.toBeNull();
  });

  describe('a failed load of the aircraft lists', () => {
    it('shows the failure message with a retry button instead of the page when a list never loaded fails', () => {
      const { store } = makeStore();
      const { container } = renderWizard(store);

      dispatch(store, failed('club'));

      expect(failureMessage(container)).not.toBeNull();
      expect(retryButton(container)).not.toBeNull();
      expect(page()).toBeNull();
    });

    it('shows the failure message when one list loaded and the other failed', () => {
      const { store } = makeStore();
      const { container } = renderWizard(store);

      dispatch(store, loaded('club', CLUB), failed('homeBase'));

      expect(failureMessage(container)).not.toBeNull();
      expect(page()).toBeNull();
    });

    it('loads the aircraft lists again when the retry button is clicked', () => {
      const { store, dispatched } = makeStore();
      const { container } = renderWizard(store);
      dispatch(store, failed('club'));
      dispatched.length = 0;

      clickRetry(container);

      expect(dispatched).toContainEqual(aircraftActions.loadAircraftSettings());
    });

    it('shows the page once both lists have loaded after a retry', () => {
      const { store } = makeStore();
      const { container } = renderWizard(store);
      dispatch(store, failed('club'));

      clickRetry(container);
      dispatch(store, loaded('club', CLUB), loaded('homeBase', HOME_BASE));

      expect(page()).not.toBeNull();
      expect(failureMessage(container)).toBeNull();
      expect(loadingIndicator()).toBeNull();
    });

    it('is forgotten once the failed list loads', () => {
      const { store } = makeStore();
      const { container } = renderWizard(store);
      dispatch(store, failed('club'), loaded('homeBase', HOME_BASE));

      dispatch(store, loaded('club', CLUB));

      expect(page()).not.toBeNull();
      expect(failureMessage(container)).toBeNull();
    });

    it('keeps the page and shows no message when the refresh of lists loaded before fails', () => {
      const { store } = makeStore(BOTH_LOADED);
      const { container } = renderWizard(store);

      dispatch(store, failed('club'), failed('homeBase'));

      expect(page()).not.toBeNull();
      expect(failureMessage(container)).toBeNull();
      expect(store.getState().settings.aircrafts.club).toEqual(CLUB);
      expect(store.getState().settings.aircrafts.homeBase).toEqual(HOME_BASE);
    });
  });
});
