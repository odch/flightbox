import React from 'react';
import { render } from '@testing-library/react';
import { Provider } from 'react-redux';
import { ThemeProvider } from 'styled-components';

(global as any).__CONF__ = {
  enabledFlightTypes: ['private', 'instruction'],
  paymentMethods: {},
  memberManagement: false,
  aerodrome: {
    name: 'Test',
    ICAO: 'LSZT',
    runways: [{ name: '06' }, { name: '24' }],
  },
};

const theme: any = {
  colors: { main: '#003863', background: '#fafafa', danger: '#e00f00' },
};

interface MockStore {
  getState: () => any;
  dispatch: (a: any) => any;
  subscribe: () => () => void;
  actions: any[];
}

const makeStore = (state: any): MockStore => {
  const actions: any[] = [];
  return {
    getState: () => state,
    dispatch: (a: any) => {
      actions.push(a);
      return a;
    },
    subscribe: () => () => {},
    actions,
  };
};

const wrap = (store: MockStore, el: React.ReactElement) => (
  <Provider store={store as any}>
    <ThemeProvider theme={theme}>{el}</ThemeProvider>
  </Provider>
);

const lastPropsOf = (mockComponent: jest.Mock) =>
  mockComponent.mock.calls[mockComponent.mock.calls.length - 1][0];

// Mock the reports module to skip sagas (which pull in pdfmake → TextEncoder).
jest.mock('../modules/reports', () => {
  const actions = jest.requireActual('../modules/reports/actions');
  return {
    ...actions,
    sagas: [],
    default: () => ({}),
  };
});

jest.mock('react-i18next', () => ({
  withTranslation: () => (Component: any) => {
    const Wrapped = (props: any) => (
      <Component {...props} t={(key: string) => key} />
    );
    Wrapped.displayName = `withTranslation(${
      Component.displayName || Component.name
    })`;
    return Wrapped;
  },
  Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

// Mock inner presentational components to avoid pulling in their deps.
jest.mock('../components/InvoiceRecipientsList', () => ({
  __esModule: true,
  default: () => <div data-testid="invoice-recipients-list" />,
}));

// jest.fn() wrappers so the customs tests below can inspect the props the
// containers pass down.
jest.mock('../components/CustomsSelfDeclarationEmailList', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'self-declaration-email-list'})),
  };
});

jest.mock('../components/CustomsSyncStatus', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'customs-sync-status'})),
  };
});

jest.mock('../components/PostLoginPasskeyPrompt', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'passkey-prompt'})),
  };
});

jest.mock('../components/AdminPage', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'admin-page'})),
  };
});

jest.mock('../components/PprRequestList', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'ppr-request-list'})),
  };
});

jest.mock('../components/PprRequestPage', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'ppr-request-page'})),
  };
});

jest.mock('../components/PprSettingsForm', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'ppr-settings-form'})),
  };
});

jest.mock('../components/PprStatusPage', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'ppr-status-page'})),
  };
});

jest.mock('../components/OperatorCheck', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'operator-check'})),
  };
});

jest.mock('../components/ApiAccess', () => ({
  __esModule: true,
  default: () => <div data-testid="api-access" />,
}));

jest.mock('../components/AircraftDropdown', () => ({
  __esModule: true,
  default: () => <div data-testid="aircraft-dropdown" />,
}));

jest.mock('../components/ItemList', () => ({
  __esModule: true,
  default: () => <div data-testid="item-list" />,
}));

// jest.fn() wrappers, so the report wiring tests can inspect the props
jest.mock('../components/YearlySummaryReportForm', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'yearly-summary-report-form'})),
  };
});

// A jest.fn() wrapper (rather than a plain stub) so the invoices format
// wiring test below can inspect the props InvoicesReportFormContainer passes
// down and drive its setFormat callback directly.
jest.mock('../components/ReportForm', () => {
  const React = require('react');
  const mockReportForm = jest.fn((_props: any) => React.createElement('div', {'data-testid': 'report-form'}));
  return {
    __esModule: true,
    default: mockReportForm,
  };
});

jest.mock('../components/AirstatReportForm', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'airstat-report-form'})),
  };
});

jest.mock('../components/wizards/ArrivalWizard/Finish', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'arrival-finish'})),
    FinishLoading: () => React.createElement('div', {'data-testid': 'arrival-finish-loading'}),
  };
});

jest.mock('../components/HelpPage', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'help-page'})),
  };
});

jest.mock('../components/ReadAccessEmailList', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'read-access-email-list'})),
  };
});

jest.mock('../components/HelpTextForm', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'help-text-form'})),
  };
});

jest.mock('../components/wizards/MovementWizard', () => ({
  HeadingType: { ARRIVAL: 'arrival', DEPARTURE: 'departure' },
}));

jest.mock('../components/MovementList/Movement', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'movement'})),
  };
});

jest.mock('../components/wizards/DepartureWizard', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'departure-wizard'})),
  };
});

jest.mock('../components/wizards/ArrivalWizard/ArrivalPaymentPage', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'arrival-payment-page'})),
  };
});

jest.mock('../components/wizards/ArrivalWizard', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'arrival-wizard'})),
  };
});

describe('container mount dispatches', () => {
  let InvoiceRecipientsListContainer: any;
  let AircraftDropdownContainer: any;
  let AircraftsItemListContainer: any;
  let ArrivalFinishContainer: any;
  let YearlySummaryReportFormContainer: any;
  let LandingsReportFormContainer: any;
  let AirstatReportFormContainer: any;
  let InvoicesReportFormContainer: any;
  let AerodromeStatusBannerContainer: any;
  let AerodromeStatusBannerToggleContainer: any;
  let ApiAccessContainer: any;

  beforeAll(() => {
    InvoiceRecipientsListContainer =
      require('./InvoiceRecipientsListContainer').default;
    AircraftDropdownContainer = require('./AircraftDropdownContainer').default;
    AircraftsItemListContainer =
      require('./AircraftsItemListContainer').default;
    ArrivalFinishContainer = require('./ArrivalFinishContainer').default;
    YearlySummaryReportFormContainer = require(
      './YearlySummaryReportFormContainer'
    ).default;
    LandingsReportFormContainer = require(
      './LandingsReportFormContainer'
    ).default;
    AirstatReportFormContainer = require('./AirstatReportFormContainer').default;
    InvoicesReportFormContainer = require(
      './InvoicesReportFormContainer'
    ).default;
    AerodromeStatusBannerContainer = require(
      './AerodromeStatusBannerContainer'
    ).default;
    AerodromeStatusBannerToggleContainer = require(
      './AerodromeStatusBannerToggleContainer'
    ).default;
    ApiAccessContainer = require('./ApiAccessContainer').default;
  });

  const countOf = (store: MockStore, type: string) =>
    store.actions.filter(a => a.type === type).length;

  it('InvoiceRecipientsListContainer dispatches LOAD_INVOICE_RECIPIENT_SETTINGS exactly once on mount', () => {
    const store = makeStore({
      settings: { invoiceRecipients: { recipients: [] } },
    });
    render(wrap(store, <InvoiceRecipientsListContainer />));
    expect(countOf(store, 'LOAD_INVOICE_RECIPIENT_SETTINGS')).toBe(1);
  });

  it('AircraftDropdownContainer dispatches LOAD_AIRCRAFTS exactly once on mount', () => {
    const store = makeStore({ aircrafts: { data: {} } });
    render(
      wrap(
        store,
        <AircraftDropdownContainer
          onChange={jest.fn()}
          onFocus={jest.fn()}
          onBlur={jest.fn()}
        />
      )
    );
    expect(countOf(store, 'LOAD_AIRCRAFTS')).toBe(1);
  });

  it('AircraftsItemListContainer dispatches LOAD_AIRCRAFT_SETTINGS exactly once on mount', () => {
    const store = makeStore({
      settings: { aircrafts: { club: {}, homeBase: {} } },
      ui: { settings: { aircrafts: { newItem: {} } } },
    });
    render(wrap(store, <AircraftsItemListContainer type="club" />));
    expect(countOf(store, 'LOAD_AIRCRAFT_SETTINGS')).toBe(1);
  });

  // The server decides whether and how the landing fee is paid: the finish
  // page loads the payment of its arrival from the API instead of the
  // aircraft settings and invoice recipients it used to decide with.
  const arrivalFinishStore = () => makeStore({
    settings: { aircrafts: {} },
    movements: {},
    auth: { data: {} },
    ui: {
      wizard: { values: { key: 'mov-1', landingCount: 1, goAroundCount: 0, feeTotalGross: 30 } },
      arrivalPayment: { payment: { status: 'idle' } },
    },
  });

  const renderArrivalFinish = (store: MockStore, props: any = {}) => render(
    wrap(
      store,
      <ArrivalFinishContainer
        itemKey="mov-1"
        immatriculation="HB-XYZ"
        email="test@example.ch"
        headingType="arrival"
        finish={jest.fn()}
        {...props}
      />
    )
  );

  it('ArrivalFinishContainer loads the payment of its arrival exactly once on mount and resets it on unmount', () => {
    const store = arrivalFinishStore();
    const { unmount } = renderArrivalFinish(store);

    const loads = store.actions.filter(a => a.type === 'ARRIVAL_PAYMENT_LOAD');
    expect(loads).toEqual([{ type: 'ARRIVAL_PAYMENT_LOAD', payload: { key: 'mov-1' } }]);
    expect(countOf(store, 'ARRIVAL_PAYMENT_RESET')).toBe(0);

    unmount();

    expect(countOf(store, 'ARRIVAL_PAYMENT_RESET')).toBe(1);
    expect(countOf(store, 'ARRIVAL_PAYMENT_LOAD')).toBe(1);
    expect(countOf(store, 'LOAD_AIRCRAFT_SETTINGS')).toBe(0);
    expect(countOf(store, 'LOAD_USER_INVOICE_RECIPIENTS')).toBe(0);
  });

  it('ArrivalFinishContainer does not load a payment when updating', () => {
    const store = arrivalFinishStore();
    renderArrivalFinish(store, { isUpdate: true });

    expect(countOf(store, 'ARRIVAL_PAYMENT_LOAD')).toBe(0);
    expect(countOf(store, 'LOAD_AIRCRAFT_SETTINGS')).toBe(0);
    expect(countOf(store, 'LOAD_USER_INVOICE_RECIPIENTS')).toBe(0);
  });

  it('ArrivalFinishContainer hands the payment of the store to the finish page', () => {
    const store = arrivalFinishStore();
    const { getByTestId, queryByTestId } = renderArrivalFinish(store);

    expect(getByTestId('arrival-finish')).toBeTruthy();
    expect(queryByTestId('arrival-finish-loading')).toBeNull();
    const props = lastPropsOf(require('../components/wizards/ArrivalWizard/Finish').default);
    expect(props.payment).toEqual({ status: 'idle' });
    expect(props.itemKey).toBe('mov-1');
    // The fees of the wizard's values, as the app records them
    expect(props.fees).toMatchObject({ landings: 1, goArounds: 0, totalGross: 30 });
    expect(props).not.toHaveProperty('enabledPaymentMethods');
    expect(props).not.toHaveProperty('invoiceRecipientNames');
    expect(props).not.toHaveProperty('isHomeBase');
  });

  it('ArrivalFinishContainer takes the fees from the wizard only, never from its parent', () => {
    const store = arrivalFinishStore();
    renderArrivalFinish(store, { fees: { landings: 9, goArounds: 9, totalGross: 999 } });

    const props = lastPropsOf(require('../components/wizards/ArrivalWizard/Finish').default);
    expect(props.fees).toMatchObject({ landings: 1, goArounds: 0, totalGross: 30 });
  });

  it('YearlySummaryReportFormContainer dispatches INIT_REPORT exactly once with name=yearlySummary', () => {
    const store = makeStore({ reports: {} });
    render(wrap(store, <YearlySummaryReportFormContainer />));
    const inits = store.actions.filter(a => a.type === 'INIT_REPORT');
    expect(inits.length).toBe(1);
    expect(inits[0].payload.name).toBe('yearlySummary');
  });

  it('LandingsReportFormContainer dispatches INIT_REPORT exactly once with name=landings', () => {
    const store = makeStore({ reports: {} });
    render(wrap(store, <LandingsReportFormContainer />));
    const inits = store.actions.filter(a => a.type === 'INIT_REPORT');
    expect(inits.length).toBe(1);
    expect(inits[0].payload.name).toBe('landings');
  });

  it('AirstatReportFormContainer dispatches INIT_REPORT exactly once with name=airstat', () => {
    const store = makeStore({ reports: {} });
    render(wrap(store, <AirstatReportFormContainer />));
    const inits = store.actions.filter(a => a.type === 'INIT_REPORT');
    expect(inits.length).toBe(1);
    expect(inits[0].payload.name).toBe('airstat');
  });

  it('InvoicesReportFormContainer dispatches INIT_REPORT exactly once with name=invoices', () => {
    const store = makeStore({ reports: {} });
    render(wrap(store, <InvoicesReportFormContainer />));
    const inits = store.actions.filter(a => a.type === 'INIT_REPORT');
    expect(inits.length).toBe(1);
    expect(inits[0].payload.name).toBe('invoices');
  });

  it('InvoicesReportFormContainer defaults format to pdf when no parameter is set', () => {
    const store = makeStore({ reports: { invoices: { date: {}, parameters: {} } } });
    render(wrap(store, <InvoicesReportFormContainer />));
    const ReportForm = require('../components/ReportForm').default;
    const lastProps = ReportForm.mock.calls[ReportForm.mock.calls.length - 1][0];
    expect(lastProps.format).toBe('pdf');
    expect(lastProps.withFormat).toBe(true);
  });

  it('InvoicesReportFormContainer passes through a format already in state', () => {
    const store = makeStore({
      reports: { invoices: { date: {}, parameters: { format: 'excel' } } },
    });
    render(wrap(store, <InvoicesReportFormContainer />));
    const ReportForm = require('../components/ReportForm').default;
    const lastProps = ReportForm.mock.calls[ReportForm.mock.calls.length - 1][0];
    expect(lastProps.format).toBe('excel');
  });

  it('InvoicesReportFormContainer dispatches SET_REPORT_PARAMETER when the format is changed', () => {
    const store = makeStore({ reports: { invoices: { date: {}, parameters: {} } } });
    render(wrap(store, <InvoicesReportFormContainer />));
    const ReportForm = require('../components/ReportForm').default;
    const lastProps = ReportForm.mock.calls[ReportForm.mock.calls.length - 1][0];

    lastProps.setFormat('excel');

    const paramActions = store.actions.filter(a => a.type === 'SET_REPORT_PARAMETER');
    expect(paramActions).toHaveLength(1);
    expect(paramActions[0].payload).toEqual({
      report: 'invoices',
      parameterName: 'format',
      parameterValue: 'excel',
    });
  });

  describe('report failures and test hooks', () => {
    const CONTAINERS = [
      ['AirstatReportFormContainer', 'airstat', '../components/AirstatReportForm', 'airstat-report'],
      ['LandingsReportFormContainer', 'landings', '../components/ReportForm', 'landings-report'],
      ['InvoicesReportFormContainer', 'invoices', '../components/ReportForm', 'invoices-report'],
      ['YearlySummaryReportFormContainer', 'yearlySummary', '../components/YearlySummaryReportForm',
        'yearly-summary-report'],
    ];
    const containerOf = (name: string) => ({
      AirstatReportFormContainer,
      LandingsReportFormContainer,
      InvoicesReportFormContainer,
      YearlySummaryReportFormContainer,
    } as any)[name];
    const formPropsOf = (formModule: string) => lastPropsOf(require(formModule).default);

    it.each(CONTAINERS)('%s passes the failure of its report to the form', (name, report, formModule) => {
      const store = makeStore({
        reports: {
          [report]: { date: { year: 2026, month: 9 }, parameters: {}, generationFailure: 'forbidden' },
          other: { date: { year: 2026, month: 9 }, parameters: {}, generationFailure: 'failed' },
        },
      });
      const Container = containerOf(name);

      render(wrap(store, <Container />));

      expect(formPropsOf(formModule).failure).toBe('forbidden');
    });

    it.each(CONTAINERS)('%s passes null without a failure', (name, report, formModule) => {
      const store = makeStore({
        reports: {
          [report]: { date: { year: 2026, month: 9 }, parameters: {} },
          other: { date: { year: 2026, month: 9 }, parameters: {}, generationFailure: 'failed' },
        },
      });
      const Container = containerOf(name);

      render(wrap(store, <Container />));

      expect(formPropsOf(formModule).failure).toBeNull();
    });

    it.each(CONTAINERS)('%s passes null before its report is initialized', (name, _report, formModule) => {
      const store = makeStore({ reports: {} });
      const Container = containerOf(name);

      render(wrap(store, <Container />));

      expect(formPropsOf(formModule).failure).toBeNull();
    });

    it.each(CONTAINERS)('%s names its form for the end-to-end tests', (name, report, formModule, dataCy) => {
      const store = makeStore({ reports: { [report]: { date: { year: 2026, month: 9 }, parameters: {} } } });
      const Container = containerOf(name);

      render(wrap(store, <Container />));

      expect(formPropsOf(formModule).dataCy).toBe(dataCy);
    });

    it.each(['invalidDate', 'failed'])('the landings form gets the failure %s as it is', failure => {
      const store = makeStore({
        reports: { landings: { date: { year: 2026, month: 9 }, parameters: {}, generationFailure: failure } },
      });

      render(wrap(store, <LandingsReportFormContainer />));

      expect(formPropsOf('../components/ReportForm').failure).toBe(failure);
    });
  });

  it('AerodromeStatusBannerContainer dispatches WATCH_CURRENT_AERODROME_STATUS exactly once on mount', () => {
    const store = makeStore({
      settings: {
        aerodromeStatus: { current: undefined },
        aerodromeStatusBannerEnabled: { enabled: false },
      },
    });
    render(wrap(store, <AerodromeStatusBannerContainer />));
    expect(countOf(store, 'WATCH_CURRENT_AERODROME_STATUS')).toBe(1);
  });

  it('AerodromeStatusBannerToggleContainer reflects the enabled flag from the store', () => {
    const store = makeStore({
      settings: {
        aerodromeStatusBannerEnabled: { enabled: true, saving: false },
      },
    });
    const { container } = render(
      wrap(store, <AerodromeStatusBannerToggleContainer />)
    );
    expect(
      (container.querySelector('input[type="checkbox"]') as HTMLInputElement)
        .checked
    ).toBe(true);
  });

  it('ApiAccessContainer dispatches LOAD_API_KEYS exactly once on mount', () => {
    const store = makeStore({
      apiKeys: {
        keys: undefined,
        availableScopes: [],
        loadError: null,
        creating: false,
        createError: null,
        revoking: [],
        revokeError: null,
      },
    });
    const { rerender } = render(wrap(store, <ApiAccessContainer />));
    rerender(wrap(store, <ApiAccessContainer />));
    expect(countOf(store, 'LOAD_API_KEYS')).toBe(1);
  });

  it('does not re-dispatch init actions when the container re-renders with same props', () => {
    const store = makeStore({ reports: {} });
    const { rerender } = render(
      wrap(store, <LandingsReportFormContainer />)
    );
    const initialInitCount = countOf(store, 'INIT_REPORT');
    expect(initialInitCount).toBe(1);
    rerender(wrap(store, <LandingsReportFormContainer />));
    expect(countOf(store, 'INIT_REPORT')).toBe(initialInitCount);
  });
});

describe('customs containers', () => {
  it('CustomsSelfDeclarationEmailListContainer passes the list state and dispatches changes', () => {
    const Container = require('./CustomsSelfDeclarationEmailListContainer').default;
    const Component = require('../components/CustomsSelfDeclarationEmailList').default;
    const store = makeStore({
      settings: {
        customsSelfDeclaration: {
          loaded: true,
          emails: ['a@example.ch'],
          saving: false,
          saveFailed: true,
        },
      },
    });
    render(wrap(store, <Container />));

    const props = lastPropsOf(Component);
    expect(props.emails).toEqual(['a@example.ch']);
    expect(props.loaded).toBe(true);
    expect(props.saveFailed).toBe(true);

    props.addEmail('b@example.ch');
    props.removeEmail('a@example.ch');
    expect(store.actions).toEqual([
      { type: 'ADD_CUSTOMS_SELF_DECLARATION_EMAIL', payload: { email: 'b@example.ch' } },
      { type: 'REMOVE_CUSTOMS_SELF_DECLARATION_EMAIL', payload: { email: 'a@example.ch' } },
    ]);
  });

  it('ReadAccessEmailListContainer passes the list state, and loads and changes the list', () => {
    const Container = require('./ReadAccessEmailListContainer').default;
    const Component = require('../components/ReadAccessEmailList').default;
    const readAccess = { emails: ['a@example.ch'], loaded: true, loadFailed: false, pending: 0, changeFailure: null };
    const store = makeStore({ settings: { readAccess } });
    render(wrap(store, <Container />));

    const props = lastPropsOf(Component);
    expect(props.readAccess).toEqual(readAccess);

    props.loadReadAccess();
    props.grantReadAccess('b@example.ch');
    props.revokeReadAccess('a@example.ch');
    expect(store.actions).toEqual([
      { type: 'LOAD_READ_ACCESS' },
      { type: 'GRANT_READ_ACCESS', payload: { email: 'b@example.ch' } },
      { type: 'REVOKE_READ_ACCESS', payload: { email: 'a@example.ch' } },
    ]);
  });

  it('CustomsSyncStatusContainer passes the status of its key', () => {
    const Container = require('./CustomsSyncStatusContainer').default;
    const Component = require('../components/CustomsSyncStatus').default;
    const invoiceStatus = { status: 'error', timestamp: '2026-10-05T12:00:00.000Z', httpStatus: 500 };
    const store = makeStore({
      settings: {
        customsSyncStatus: {
          statuses: {
            selfDeclarationEmails: { status: 'ok', timestamp: '2026-10-05T13:00:00.000Z' },
            invoiceRecipients: invoiceStatus,
          },
        },
      },
    });
    render(wrap(store, <Container statusKey="invoiceRecipients" />));

    expect(lastPropsOf(Component).status).toBe(invoiceStatus);
  });

  it('CustomsSyncStatusContainer passes no status before the first sync', () => {
    const Container = require('./CustomsSyncStatusContainer').default;
    const Component = require('../components/CustomsSyncStatus').default;
    const store = makeStore({ settings: { customsSyncStatus: { statuses: {} } } });
    render(wrap(store, <Container statusKey="selfDeclarationEmails" />));

    expect(lastPropsOf(Component).status).toBeUndefined();
  });

  it('AdminPageContainer passes the customs availability and can check it', () => {
    const Container = require('./AdminPageContainer').default;
    const Component = require('../components/AdminPage').default;
    const store = makeStore({
      auth: { data: { admin: true } },
      settings: { guestAccessToken: { token: null }, kioskAccessToken: { token: null } },
      customs: { available: true },
      ppr: { data: [], scope: null },
    });
    render(wrap(store, <Container />));

    const props = lastPropsOf(Component);
    expect(props.customsAvailable).toBe(true);

    props.checkCustomsAvailability();
    expect(store.actions).toEqual([{ type: 'CHECK_CUSTOMS_AVAILABILITY' }]);
  });

  it('AdminPageContainer passes the number of open PPR requests and can load them', () => {
    const Container = require('./AdminPageContainer').default;
    const Component = require('../components/AdminPage').default;
    const store = makeStore({
      auth: { data: { admin: true } },
      settings: { guestAccessToken: { token: null }, kioskAccessToken: { token: null } },
      customs: { available: null },
      ppr: {
        data: [
          { key: 'r1', status: 'pending', plannedDate: '2099-01-01' },
          { key: 'r2', status: 'approved', plannedDate: '2099-01-01' },
          { key: 'r3', status: 'pending', plannedDate: '2000-01-01' },
        ],
        scope: 'all',
      },
    });
    render(wrap(store, <Container />));

    const props = lastPropsOf(Component);
    expect(props.pprOpenCount).toBe(1);

    props.loadPprRequests('all');
    expect(store.actions).toEqual([{ type: 'LOAD_PPR_REQUESTS', payload: { scope: 'all' } }]);
  });
});

describe('PprRequestListContainer', () => {
  const pprState = (fields: any = {}) => ({
    data: [{ key: 'r1', status: 'pending' }],
    loading: false,
    loadFailed: false,
    scope: 'all',
    settings: { loaded: true, loadFailed: false },
    form: { reviewFailed: false, revokeFailed: false },
    ...fields,
  });

  // The mock store doesn't notify its subscribers: one render per state
  const propsFor = (ppr: any, ownProps: any = {}) => {
    const Container = require('./PprRequestListContainer').default;
    const Component = require('../components/PprRequestList').default;
    const store = makeStore({ ppr });
    render(wrap(store, <Container {...ownProps} />));
    return { props: lastPropsOf(Component), store };
  };

  it('passes the requests, and whether they are all requests (not the pilot\'s own)', () => {
    const { props } = propsFor(pprState());
    expect(props.data).toEqual([{ key: 'r1', status: 'pending' }]);
    expect(props.loaded).toBe(true);
    expect(propsFor(pprState({ scope: 'own' })).props.loaded).toBe(false);
    expect(propsFor(pprState({ scope: null })).props.loaded).toBe(false);
  });

  it('passes whether the last load failed', () => {
    expect(propsFor(pprState()).props.loadFailed).toBe(false);
    expect(propsFor(pprState({ loadFailed: true })).props.loadFailed).toBe(true);
  });

  it('passes the settings above the list as ready once loaded, or once their load failed', () => {
    const ready = (settings: any) => propsFor(pprState({ settings })).props.settingsReady;
    expect(ready({ loaded: false, loadFailed: false })).toBe(false);
    expect(ready({ loaded: true, loadFailed: false })).toBe(true);
    expect(ready({ loaded: false, loadFailed: true })).toBe(true);
  });

  it('passes the information for pilots of the settings, which an approval starts from', () => {
    const settings = { loaded: true, loadFailed: false, pilotInfo: 'Piste 05/23' };
    expect(propsFor(pprState({ settings })).props.pilotInfo).toBe('Piste 05/23');
  });

  it('passes the key of a link through, and loads all requests', () => {
    const { props, store } = propsFor(pprState(), { linkedKey: '-Nabc' });
    expect(props.linkedKey).toBe('-Nabc');

    props.loadPprRequests();
    expect(store.actions).toEqual([{ type: 'LOAD_PPR_REQUESTS', payload: { scope: 'all' } }]);
  });
});

describe('PprReadOnlyRequestListContainer', () => {
  it('passes all requests read only, without the settings of the admins, and loads all requests', () => {
    const Container = require('./PprReadOnlyRequestListContainer').default;
    const Component = require('../components/PprRequestList').default;
    const ppr = {
      data: [{ key: 'r1', status: 'pending' }],
      loading: false,
      loadFailed: false,
      scope: 'all',
      settings: { loaded: false, loadFailed: false },
      form: { reviewFailed: false, revokeFailed: false },
    };
    const store = makeStore({ ppr });
    render(wrap(store, <Container/>));
    const props = lastPropsOf(Component);

    expect(props.data).toEqual([{ key: 'r1', status: 'pending' }]);
    expect(props.loaded).toBe(true);
    expect(props.readOnly).toBe(true);
    // Nothing waits for the settings, which only admins may load
    expect(props.settingsReady).toBe(true);
    expect(props.reviewPprRequest).toBeUndefined();
    expect(props.revokePprApproval).toBeUndefined();

    props.loadPprRequests();
    expect(store.actions).toEqual([{ type: 'LOAD_PPR_REQUESTS', payload: { scope: 'all' } }]);
  });
});

describe('PPR request containers', () => {
  const pprState = {
    form: {
      submitting: false,
      submitted: true,
      result: { key: 'r1', status: 'pending', statusToken: 't1' },
      commitFailed: false,
      rateLimited: true,
    },
    initialValues: { plannedTime: '10:30' },
  };
  const state = (auth: any, privacyPolicyUrl: string | null = 'https://aerodrome.ch/privacy') => ({
    auth,
    ppr: pprState,
    profile: { profile: undefined },
    settings: { privacyPolicyUrl: { url: privacyPolicyUrl } },
  });

  const pagePropsOf = (path: string, storeState: any) => {
    const Container = require(path).default;
    const Component = require('../components/PprRequestPage').default;
    const store = makeStore(storeState);
    render(wrap(store, <Container />));
    return { props: lastPropsOf(Component), store };
  };

  it('PprRequestPageContainer submits with the login', () => {
    const { props, store } = pagePropsOf('./PprRequestPageContainer', state({ authenticated: true }));
    expect(props.withoutLogin).toBeUndefined();

    props.onSubmit({ firstname: 'Max' });
    expect(store.actions).toEqual([{ type: 'SUBMIT_PPR_REQUEST', payload: { values: { firstname: 'Max' } } }]);
  });

  // A guest session: the privacy policy was accepted with the login
  it('PprGuestRequestPageContainer passes the form without login and submits without login', () => {
    const { props, store } = pagePropsOf('./PprGuestRequestPageContainer', state({ authenticated: true, data: { guest: true } }));

    expect(props).toEqual(expect.objectContaining({
      submitted: true,
      result: { key: 'r1', status: 'pending', statusToken: 't1' },
      rateLimited: true,
      initialValues: { plannedTime: '10:30' },
      withoutLogin: true,
    }));
    expect(props).not.toHaveProperty('visitor');
    expect(props).not.toHaveProperty('privacyPolicyUrl');

    props.onSubmit({ email: 'max@example.com' });
    expect(store.actions).toEqual([
      { type: 'SUBMIT_PPR_GUEST_REQUEST', payload: { values: { email: 'max@example.com' } } },
    ]);
  });

  it('HelpPageContainer passes the help text and loads it', () => {
    const Container = require('./HelpPageContainer').default;
    const Component = require('../components/HelpPage').default;
    const store = makeStore({ settings: { helpText: { text: 'Tel. 079 123 45 67', loaded: true } } });
    render(wrap(store, <Container />));

    const props = lastPropsOf(Component);
    expect(props.helpText).toBe('Tel. 079 123 45 67');

    props.loadHelpText();
    expect(store.actions).toEqual([{ type: 'LOAD_HELP_TEXT' }]);
  });

  it('HelpTextFormContainer passes the help text state, and loads and saves the text', () => {
    const Container = require('./HelpTextFormContainer').default;
    const Component = require('../components/HelpTextForm').default;
    const helpText = { text: 'Tel. 079 123 45 67', loaded: true, saving: false };
    const store = makeStore({ settings: { helpText } });
    render(wrap(store, <Container />));

    const props = lastPropsOf(Component);
    expect(props.helpText).toEqual(helpText);

    props.loadHelpText();
    props.saveHelpText(null);
    expect(store.actions).toEqual([
      { type: 'LOAD_HELP_TEXT' },
      { type: 'SAVE_HELP_TEXT', payload: { text: null } },
    ]);
  });

  it('PprSettingsFormContainer passes the settings and the guest access token, for the website link with it', () => {
    const Container = require('./PprSettingsFormContainer').default;
    const Component = require('../components/PprSettingsForm').default;
    const settings = { adminEmail: 'ppr@aerodrome.ch', loaded: true };
    render(wrap(makeStore({ ppr: { settings }, settings: { guestAccessToken: { token: 'guest-token-1' } } }), <Container />));

    expect(lastPropsOf(Component)).toEqual(expect.objectContaining({ settings, guestAccessToken: 'guest-token-1' }));
  });

  it('PprStatusPageContainer passes the request of the status link, and loads, withdraws and forgets it', () => {
    const Container = require('./PprStatusPageContainer').default;
    const Component = require('../components/PprStatusPage').default;
    const status = { request: { status: 'pending' }, loading: false, withdrawing: true, notice: 'withdrawFailed' };
    const store = makeStore({ auth: { authenticated: false }, ppr: { status } });
    render(wrap(store, <Container />));

    const props = lastPropsOf(Component);
    expect(props).toEqual(expect.objectContaining({ ...status, visitor: true }));
    // PPR is off in this config
    expect(props.canRequest).toBe(false);

    props.loadPprStatus('r1', 't1');
    props.withdrawPprRequest('r1', 't1');
    props.resetPprStatus();
    expect(store.actions).toEqual([
      { type: 'LOAD_PPR_STATUS', payload: { key: 'r1', token: 't1' } },
      { type: 'WITHDRAW_PPR_REQUEST', payload: { key: 'r1', token: 't1' } },
      { type: 'RESET_PPR_STATUS' },
    ]);
  });

  describe('PprStatusPageContainer offers a new request', () => {
    const conf = (global as any).__CONF__;
    const canRequestWith = (auth: any) => {
      const Container = require('./PprStatusPageContainer').default;
      const Component = require('../components/PprStatusPage').default;
      const status = { request: null, loading: false, withdrawing: false, notice: null };
      render(wrap(makeStore({ auth, ppr: { status } }), <Container />));
      return lastPropsOf(Component).canRequest;
    };

    afterEach(() => {
      (global as any).__CONF__ = conf;
    });

    it.each([
      // A guest's tab with the status link has no session, and the login
      // offers the guest session only with the aerodrome's link
      ['visitors', { authenticated: false }, false],
      ['logins with an email address', { authenticated: true, data: { email: 'max@example.com' } }, true],
      ['guest sessions', { authenticated: true, data: { guest: true } }, true],
    ])('to %s: %p', (name, auth, expected) => {
      (global as any).__CONF__ = { ...conf, ppr: true };
      expect(canRequestWith(auth)).toBe(expected);
    });
  });
});

describe('movement changes of logins with read access', () => {
  const conf = (global as any).__CONF__;
  const READER = { uid: 'r1', email: 'reader@example.com', admin: false, readAccess: true, guest: false, kiosk: false };
  const ADMIN = { ...READER, uid: 'a1', admin: true, readAccess: false };
  const own = { key: '-own', type: 'departure', createdBy: 'reader@example.com' };
  const foreign = { key: '-foreign', type: 'departure', createdBy: 'pilot@example.com' };

  beforeEach(() => {
    (global as any).__CONF__ = { ...conf, loginForm: 'email' };
  });

  afterEach(() => {
    (global as any).__CONF__ = conf;
  });

  describe('MovementListMovementContainer', () => {
    const readOnlyFor = (authData: any, data: any) => {
      const Container = require('./MovementListMovementContainer').default;
      const Component = require('../components/MovementList/Movement').default;
      const state = { auth: { data: authData }, customs: { loading: false }, aerodromes: { data: null } };
      render(wrap(makeStore(state), <Container data={data} />));
      return lastPropsOf(Component).readOnly;
    };

    it('passes the movements of others as read-only, their own not', () => {
      expect(readOnlyFor(READER, foreign)).toBe(true);
      expect(readOnlyFor(READER, own)).toBe(false);
    });

    it('passes no movement as read-only to admins, or where logins are shared', () => {
      expect(readOnlyFor(ADMIN, foreign)).toBe(false);
      (global as any).__CONF__ = conf;
      expect(readOnlyFor(READER, foreign)).toBe(false);
    });
  });

  describe.each([
    ['DeparturePageContainer', '../components/wizards/DepartureWizard'],
    ['ArrivalPageContainer', '../components/wizards/ArrivalWizard'],
  ])('%s', (containerName, componentPath) => {
    const lockedFor = (authData: any, values: any, lockDate: number | null = null) => {
      const Container = require('./' + containerName).default;
      const Component = require(componentPath).default;
      const state = {
        auth: { data: authData },
        ui: { wizard: { initialized: true, values } },
        settings: { lockDate: { loading: false, date: lockDate } },
      };
      render(wrap(makeStore(state), <Container />));
      return lastPropsOf(Component).locked;
    };

    it('opens an existing movement of another read-only', () => {
      expect(lockedFor(READER, { ...foreign, date: '2026-06-01', time: '10:00' })).toBe(true);
    });

    it('opens their own movement, a new one or any one for admins editable', () => {
      expect(lockedFor(READER, { ...own, date: '2026-06-01', time: '10:00' })).toBe(false);
      expect(lockedFor(READER, { date: '2026-06-01', time: '10:00' })).toBe(false);
      expect(lockedFor(ADMIN, { ...foreign, date: '2026-06-01', time: '10:00' })).toBe(false);
    });

    it('still locks the movements of a locked period', () => {
      const lockDate = new Date('2026-06-30').getTime();
      expect(lockedFor(READER, { ...own, date: '2026-06-01', time: '10:00' }, lockDate)).toBe(true);
    });

    it('passes leaveWizard, which leaves the wizard', () => {
      const Container = require('./' + containerName).default;
      const Component = require(componentPath).default;
      const store = makeStore({
        auth: { data: READER },
        ui: { wizard: { initialized: false, values: {} } },
        settings: { lockDate: { loading: true, date: null } },
      });
      render(wrap(store, <Container />));

      store.actions.length = 0;
      lastPropsOf(Component).leaveWizard();

      expect(store.actions).toEqual([{ type: 'LEAVE_WIZARD' }]);
    });
  });

  it('ArrivalPaymentPageContainer passes leaveWizard, which leaves the wizard', () => {
    const Container = require('./ArrivalPaymentPageContainer').default;
    const Component = require('../components/wizards/ArrivalWizard/ArrivalPaymentPage').default;
    const store = makeStore({
      auth: { data: READER },
      ui: { wizard: { initialized: false, values: {} } },
      settings: { lockDate: { loading: true, date: null } },
    });
    render(wrap(store, <Container />));

    store.actions.length = 0;
    lastPropsOf(Component).leaveWizard();

    expect(store.actions).toEqual([{ type: 'LEAVE_WIZARD' }]);
  });
});

describe('movement detection containers', () => {
  const mdState = {
    date: '2026-07-14',
    filter: 'open',
    day: { loading: false, data: null },
    pendingActions: { a: true },
    actionError: null,
    pilots: {},
    linkCandidates: { date: null, loading: false, data: [] },
    pendingRecord: null,
    returnTo: null,
  };

  const propsOf = (component: any) => {
    const calls = component.mock.calls;
    return calls[calls.length - 1][0];
  };

  it('OperatorCheckContainer starts watching the day once on mount and stops on unmount', () => {
    const Container = require('./OperatorCheckContainer').default;
    const store = makeStore({ movementDetections: mdState });
    const { rerender, unmount } = render(wrap(store, <Container />));
    rerender(wrap(store, <Container />));

    expect(store.actions.filter(a => a.type === 'MOVEMENT_DETECTIONS_WATCH_DAY_START')).toHaveLength(1);
    expect(store.actions.filter(a => a.type === 'MOVEMENT_DETECTIONS_WATCH_DAY_STOP')).toHaveLength(0);

    unmount();
    expect(store.actions.filter(a => a.type === 'MOVEMENT_DETECTIONS_WATCH_DAY_STOP')).toHaveLength(1);
  });

  it('OperatorCheckContainer maps the state and the action creators', () => {
    const Container = require('./OperatorCheckContainer').default;
    const Component = require('../components/OperatorCheck').default;
    const store = makeStore({ movementDetections: mdState });
    render(wrap(store, <Container />));

    const props = propsOf(Component);
    expect(props.date).toBe('2026-07-14');
    expect(props.filter).toBe('open');
    expect(props.day).toBe(mdState.day);
    expect(props.pendingActions).toBe(mdState.pendingActions);
    expect(props.actionError).toBeNull();
    expect(props.pilots).toBe(mdState.pilots);
    expect(props.linkCandidates).toBe(mdState.linkCandidates);

    store.actions.length = 0;
    props.setDate('2026-07-13');
    props.setFilter('all');
    props.performAction({ action: 'reopen', detectionIds: ['a'] });
    props.loadPilots('HBXYZ');
    props.loadLinkCandidates('2026-07-14');
    props.recordFromRow('d_x');
    props.editFromRow('c_x');
    expect(store.actions.map(a => a.type)).toEqual([
      'MOVEMENT_DETECTIONS_SET_DATE',
      'MOVEMENT_DETECTIONS_SET_FILTER',
      'MOVEMENT_DETECTIONS_PERFORM_ACTION',
      'MOVEMENT_DETECTIONS_LOAD_PILOTS',
      'MOVEMENT_DETECTIONS_LOAD_LINK_CANDIDATES',
      'MOVEMENT_DETECTIONS_RECORD_FROM_ROW',
      'MOVEMENT_DETECTIONS_EDIT_FROM_ROW',
    ]);
  });
});

describe('PostLoginPasskeyPromptContainer', () => {
  const CENTRAL_SIGN_IN = {
    issuer: 'https://app.dev.flightbox.aero',
    jwksUri: 'https://app.dev.flightbox.aero/oidc/jwks',
    clientId: 'flightbox-web-lsze-test',
    redirectUri: 'https://lsze-test.web.app/central-sign-in',
    profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile',
  };
  const conf = (global as any).__CONF__;

  beforeEach(() => {
    (global as any).__CONF__ = { ...conf, passkeysEnabled: true };
    (global as any).__CENTRAL_SIGN_IN__ = CENTRAL_SIGN_IN;
  });

  afterEach(() => {
    (global as any).__CONF__ = conf;
    delete (global as any).__CENTRAL_SIGN_IN__;
  });

  const shows = (profile: Record<string, unknown> | undefined): boolean => {
    const Container = require('./PostLoginPasskeyPromptContainer').default;
    const Component = require('../components/PostLoginPasskeyPrompt').default;
    const store = makeStore({
      auth: {
        authenticated: true,
        data: { uid: 'user-123', email: 'erika@example.ch', guest: false, kiosk: false },
        passkeys: [],
        passkeyRegistration: { submitting: false, failure: false },
      },
      profile: { profile, saving: false },
    });
    render(wrap(store, <Container />));
    return lastPropsOf(Component).show;
  };

  it('offers a passkey to a pilot with a profile of their own', () => {
    expect(shows({ firstname: 'Erika' })).toBe(true);
  });

  it('offers none to a pilot whose profile is the pilot app\'s', () => {
    expect(shows({ firstname: 'Erika', centralProfileSyncedAt: '2026-12-13T10:00:00.000Z' })).toBe(false);
  });

  it('waits for the profile', () => {
    expect(shows(undefined)).toBe(false);
  });

  it('offers one without the profile where the instance keeps none', () => {
    (global as any).__CONF__ = { ...conf, passkeysEnabled: true, profileEnabled: false };
    expect(shows(undefined)).toBe(true);
  });
});
