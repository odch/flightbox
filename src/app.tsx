import '../reset.css';
import React from 'react';
import { createRoot } from 'react-dom/client';
// Uses unstable_HistoryRouter because the same history singleton is
// shared with sagas (imperative `history.push(...)`) and with the
// reducer factory. The stable v7 router exports (BrowserRouter,
// HashRouter, createXRouter) all own their history internally and
// don't accept an external instance. The "unstable" label is RR
// policy — the runtime contract has been stable across v6 and v7.
import {unstable_HistoryRouter as HistoryRouter} from 'react-router-dom';
import {Provider} from 'react-redux';
import {applyMiddleware, compose, createStore} from 'redux';
import createSagaMiddleware from 'redux-saga';
import {ThemeProvider} from 'styled-components';
import moment from 'moment';

import 'moment/locale/de-ch';
import i18n from './i18n';

const momentLocale = (lang: string) => lang === 'en' ? 'en' : 'de-ch';
moment.locale(momentLocale(i18n.language));
i18n.on('languageChanged', lang => {
  moment.locale(momentLocale(lang));
  localStorage.setItem('flightbox_language', lang);
});

import {history} from './history'
import reducer, {sagas} from './modules';
import autoRestart from './util/autoRestartSaga';

import App from './containers/AppContainer';

import GlobalStyle from './style/global-style';

import * as Sentry from "@sentry/react";

import ErrorFallback from './components/ErrorFallback';
import StatusBarFill from './components/StatusBarFill';
import { getMidnightDelayMs } from './util/getMidnightDelay';
import { shouldReloadOnControllerChange, markReload } from './util/shouldReloadOnControllerChange';
import { redactBreadcrumb, redactEvent } from './util/sentryRedaction';
import { sanitizeAction } from './util/devToolsSanitizer';

Sentry.init({
  dsn: "https://8a606d82aa68850021fbfac2ffda30b5@o4509293310967808.ingest.de.sentry.io/4509293314113617",
  // The dev server (`npm start`, also used by the Cypress runs in CI)
  // must not report: its errors would eat the reserved Sentry volume
  enabled: !__DEV__,
  // When the browser deletes the site data while the page runs (seen on
  // iOS), Firebase's own IndexedDB reads fail. Firebase copes with it,
  // but leaves some of these rejections unhandled. Our code does not use
  // IndexedDB itself.
  ignoreErrors: [
    /Database deleted by request of the user/,
    /The database connection is closing/,
  ],
  // Our DPA rules out personal data in Sentry. Sentry v11 collects user
  // info (incl. IP address), cookies, headers and bodies by default, so
  // switch every data collection category off explicitly.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
  },
  // The URLs Sentry keeps can hold the token of a PPR status link
  beforeSend: redactEvent,
  beforeBreadcrumb: redactBreadcrumb,
});

const theme = require('../theme/' + __THEME__);

const sagaMiddleware = createSagaMiddleware();

let middleware: any = applyMiddleware(sagaMiddleware);

// The DevTools record no bearer of a sign-in (util/devToolsSanitizer.ts)
if ((window as any).__REDUX_DEVTOOLS_EXTENSION__) {
  middleware = compose(middleware, (window as any).__REDUX_DEVTOOLS_EXTENSION__({
    trace: true,
    actionSanitizer: sanitizeAction,
  }));
}

const store = createStore((reducer as any)(history), middleware);

sagaMiddleware.run(autoRestart(sagas));

createRoot(document.getElementById('app')!).render(
  <Provider store={store}>
    <Sentry.ErrorBoundary fallback={<ErrorFallback />}>
      <GlobalStyle/>
      <ThemeProvider theme={theme}>
        <HistoryRouter history={history as any}>
          <App/>
        </HistoryRouter>
        <StatusBarFill/>
      </ThemeProvider>
    </Sentry.ErrorBoundary>
  </Provider>
);

setTimeout(() => window.location.reload(), getMidnightDelayMs());

if (!__DEV__ && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js').then(registration => {
      setInterval(() => {
        registration.update().catch(() => {});
      }, 3 * 60 * 1000);
    }).catch(err => {
      console.error('SW registration failed', err);
    });
  });

  let hasController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hasController && shouldReloadOnControllerChange()) {
      markReload();
      window.location.reload();
    }
    hasController = true;
  });
}
