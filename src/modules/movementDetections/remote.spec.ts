import {equalTo, get, limitToLast, orderByChild, query} from 'firebase/database';
import firebase from '../../util/firebase';
import {loadRecentByImmatriculation, RECENT_LIMIT} from './remote';

jest.mock('../../util/firebase', () => ({
  __esModule: true,
  default: jest.fn((path: string) => ({ref: path})),
}));

jest.mock('firebase/database', () => ({
  query: jest.fn((ref, ...constraints) => ({ref, constraints})),
  orderByChild: jest.fn(child => ({orderByChild: child})),
  equalTo: jest.fn(value => ({equalTo: value})),
  limitToLast: jest.fn(limit => ({limitToLast: limit})),
  get: jest.fn(() => Promise.resolve('snapshot')),
}));

describe('modules', () => {
  describe('movementDetections', () => {
    describe('remote', () => {
      it('queries the latest movements of a registration', async () => {
        const result = await loadRecentByImmatriculation('/arrivals', 'HBXYZ');

        expect(firebase).toHaveBeenCalledWith('/arrivals');
        expect(orderByChild).toHaveBeenCalledWith('immatriculation');
        expect(equalTo).toHaveBeenCalledWith('HBXYZ');
        expect(limitToLast).toHaveBeenCalledWith(RECENT_LIMIT);
        expect(RECENT_LIMIT).toBe(10);
        expect(query).toHaveBeenCalledWith(
          {ref: '/arrivals'},
          {orderByChild: 'immatriculation'},
          {equalTo: 'HBXYZ'},
          {limitToLast: 10}
        );
        expect(get).toHaveBeenCalledWith({
          ref: {ref: '/arrivals'},
          constraints: [{orderByChild: 'immatriculation'}, {equalTo: 'HBXYZ'}, {limitToLast: 10}],
        });
        expect(result).toBe('snapshot');
      });
    });
  });
});
