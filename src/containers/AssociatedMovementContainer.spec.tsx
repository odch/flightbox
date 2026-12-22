import React from 'react';
import { render } from '@testing-library/react';
import { Provider } from 'react-redux';

jest.mock('../components/MovementList/AssociatedMovement', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: jest.fn((_props: any) => React.createElement('div', {'data-testid': 'associated-movement'})),
  };
});

import AssociatedMovement from '../components/MovementList/AssociatedMovement';
import AssociatedMovementContainer from './AssociatedMovementContainer';
import { FORBIDDEN_MOVEMENT } from '../modules/movements/reducer';

const LOADED = { key: 'a1', type: 'arrival', immatriculation: 'HBKOF' };

const propsFor = (associatedMovement: any, byKey: any = { a1: LOADED }) => {
  const state = { movements: { byKey } };
  const store: any = {
    getState: () => state,
    dispatch: (a: any) => a,
    subscribe: () => () => {},
  };
  (AssociatedMovement as unknown as jest.Mock).mockClear();
  render(
    <Provider store={store}>
      <AssociatedMovementContainer associatedMovement={associatedMovement} />
    </Provider>
  );
  const calls = (AssociatedMovement as unknown as jest.Mock).mock.calls;
  return calls[calls.length - 1][0];
};

describe('AssociatedMovementContainer', () => {
  it('takes the loaded partner by its key', () => {
    expect(propsFor({ type: 'arrival', key: 'a1' }).associatedMovementData).toBe(LOADED);
  });

  it('leaves a partner that is not loaded yet undefined (the view loads it)', () => {
    expect(propsFor({ type: 'arrival', key: 'a2' }).associatedMovementData).toBeUndefined();
  });

  // The list API leaves out the key of a partner the user may not read:
  // the view must show "recorded by another person" at once and never load
  // an undefined key.
  it.each(['departure', 'arrival'])(
    'marks a %s partner without a key as recorded by another person',
    type => {
      const props = propsFor({ type }, { undefined: LOADED });
      expect(props.associatedMovementData).toBe(FORBIDDEN_MOVEMENT);
    }
  );

  it('is null for none', () => {
    expect(propsFor({ type: 'none' }).associatedMovementData).toBeNull();
  });

  it.each([
    ['nothing stored yet (null)', null],
    ['no association given', undefined],
  ])('is undefined for %s (the view shows its spinner)', (label, associatedMovement) => {
    expect(propsFor(associatedMovement).associatedMovementData).toBeUndefined();
  });
});
