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

const stateWith = (uiMovements: any) => ({
  movements: {
    data: new ImmutableItemsArray([]),
    associatedMovements: { departures: {}, arrivals: {} },
    filter: { date: { start: null, end: null } },
    loading: false,
    loadingFailed: false,
  },
  settings: {
    lockDate: { loading: false, date: null },
    aircrafts: { club: {}, homeBase: {} },
  },
  ui: { movements: uiMovements },
  auth: { data: { uid: 'pilot-uid', admin: false } },
});

const propsFor = (uiMovements: any) => {
  const state = stateWith(uiMovements);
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
});
