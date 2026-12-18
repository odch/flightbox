import React from 'react';
import { render } from '@testing-library/react';
import { Provider } from 'react-redux';
import ImmutableItemsArray from '../util/ImmutableItemsArray';

jest.mock('../components/MovementList', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'movement-list'})),
  };
});

import MovementList from '../components/MovementList';
import MovementListContainer from './MovementListContainer';

const stateWith = (uiMovements: any, movements: any = {}) => ({
  movements: {
    data: new ImmutableItemsArray([]),
    associatedMovements: { departures: {}, arrivals: {} },
    filter: { date: { start: null, end: null } },
    loading: false,
    loadingFailed: false,
    next: null,
    truncated: false,
    version: null,
    ...movements,
  },
  settings: {
    lockDate: { loading: false, date: null },
    aircrafts: { club: {}, homeBase: {} },
  },
  ui: { movements: uiMovements },
  auth: { data: { uid: 'pilot-uid', admin: false } },
});

const propsFor = (uiMovements: any, movements: any = {}) => {
  const state = stateWith(uiMovements, movements);
  const store: any = {
    getState: () => state,
    dispatch: (a: any) => a,
    subscribe: () => () => {},
  };
  (MovementList as unknown as jest.Mock).mockClear();
  render(
    <Provider store={store}>
      <MovementListContainer />
    </Provider>
  );
  const calls = (MovementList as unknown as jest.Mock).mock.calls;
  return calls[calls.length - 1][0];
};

describe('MovementListContainer', () => {
  const ITEM = { key: 'movement-key', type: 'departure' };

  it.each(['locked', 'failed'])(
    'passes the delete failure %s of the open dialog to the list',
    failure => {
      const props = propsFor({
        deleteConfirmation: ITEM,
        deleteFailure: failure,
        selected: null,
        filterExpanded: false,
      });

      expect(props.deleteConfirmation).toBe(ITEM);
      expect(props.deleteFailure).toBe(failure);
    }
  );

  it('passes no delete failure while there is none', () => {
    const props = propsFor({
      deleteConfirmation: ITEM,
      deleteFailure: null,
      selected: null,
      filterExpanded: false,
    });

    expect(props.deleteFailure).toBeNull();
  });

  it.each([
    ['the key of the movement being deleted', 'movement-key'],
    ['null while none is', null],
  ])('passes %s as deletingKey', (label, deleting) => {
    const props = propsFor({
      deleteConfirmation: ITEM,
      deleteFailure: null,
      deleting,
      selected: null,
      filterExpanded: false,
    });

    expect(props.deletingKey).toBe(deleting);
  });

  it('passes the delete of the movements module as deleteItem', () => {
    const props = propsFor({
      deleteConfirmation: null,
      deleteFailure: null,
      selected: null,
      filterExpanded: false,
    });

    const hide = () => ({ type: 'HIDE' });
    expect(props.deleteItem('departure', 'movement-key', hide)).toEqual({
      type: 'DELETE_MOVEMENT',
      payload: { movementType: 'departure', key: 'movement-key', successAction: hide },
    });
  });

  const NO_DIALOG = {
    deleteConfirmation: null,
    deleteFailure: null,
    selected: null,
    filterExpanded: false,
  };
  const DATE_FILTER = { date: { start: '2017-04-11', end: '2017-04-13' } };

  it('passes the start and stop of the polling', () => {
    const props = propsFor(NO_DIALOG);

    expect(props.startPolling()).toEqual({ type: 'START_MOVEMENT_POLLING' });
    expect(props.stopPolling()).toEqual({ type: 'STOP_MOVEMENT_POLLING' });
  });

  it('shows the truncation of a filtered span', () => {
    expect(propsFor(NO_DIALOG, { filter: DATE_FILTER, truncated: true }).truncated).toBe(true);
  });

  it.each([
    ['without a date filter', { truncated: true }],
    ['when the span was not cut', { filter: DATE_FILTER, truncated: false }],
  ])('shows no truncation %s', (label, movements) => {
    expect(propsFor(NO_DIALOG, movements).truncated).toBe(false);
  });

  // The rows of the list API carry their association in the state's maps:
  // with a key, without one (a partner the user may not read), none, or
  // null while nothing is stored yet.
  it('puts every association of the state on its row', () => {
    const rows = [
      { key: 'd1', type: 'departure', date: '2017-04-11', time: '10:00' },
      { key: 'd2', type: 'departure', date: '2017-04-11', time: '09:00' },
      { key: 'a1', type: 'arrival', date: '2017-04-11', time: '08:00' },
      { key: 'a2', type: 'arrival', date: '2017-04-11', time: '07:00' },
    ];
    const props = propsFor(NO_DIALOG, {
      data: new ImmutableItemsArray(rows),
      associatedMovements: {
        departures: { d1: { type: 'arrival', key: 'a1' }, d2: { type: 'arrival' } },
        arrivals: { a1: { type: 'none' }, a2: null },
      },
    });

    expect(props.items.array.map((m: any) => [m.key, m.associatedMovement])).toEqual([
      ['d1', { type: 'arrival', key: 'a1' }],
      ['d2', { type: 'arrival' }],
      ['a1', { type: 'none' }],
      ['a2', null],
    ]);
  });
});
