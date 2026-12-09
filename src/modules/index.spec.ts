// Skip the reports sagas (they pull in pdfmake).
jest.mock('./reports', () => {
  const actions = jest.requireActual('./reports/actions');
  return {
    ...actions,
    sagas: function* reportsSagas() { /* no-op */ },
    default: (state = {}) => state,
  };
});

import createRootReducer, {sagas as rootSaga} from './index';
import {sagas as movementDetectionsSagas} from './movementDetections';
import {sagas as movementsSagas} from './movements';

const forkedSagas = (): unknown[] => {
  const generator = rootSaga();
  const effect: any = generator.next().value;
  return effect.payload.map((fork: any) => fork.payload.fn);
};

describe('modules', () => {
  describe('rootSaga', () => {
    afterEach(() => {
      delete (global as any).__CONF__;
    });

    it.each([
      ['__CONF__ is undefined', undefined],
      ['the flag is not set', {}],
      ['the flag is false', {movementDetectionEnabled: false}],
      ['the flag is not the boolean true', {movementDetectionEnabled: 'true'}],
    ])('does not fork the movementDetections saga when %s', (_, conf) => {
      if (conf !== undefined) {
        (global as any).__CONF__ = conf;
      }
      const sagas = forkedSagas();
      expect(sagas).toContain(movementsSagas);
      expect(sagas).not.toContain(movementDetectionsSagas);
    });

    it('forks the movementDetections saga when the flag is true', () => {
      (global as any).__CONF__ = {movementDetectionEnabled: true};
      expect(forkedSagas()).toContain(movementDetectionsSagas);
    });
  });

  describe('rootReducer', () => {
    it('registers the movementDetections slice with its default state', () => {
      const state: any = createRootReducer()(undefined, {type: '@@INIT'});
      expect(state.movementDetections).toEqual(expect.objectContaining({
        filter: 'open',
        day: {loading: false, data: null},
        returnTo: null,
        pendingRecord: null,
      }));
    });
  });
});
