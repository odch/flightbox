import {get, set, update} from 'firebase/database';
import {appApiRequest, AppApiError} from '../../util/appApi';
import {acceptPrivacyPolicy, addAircraft, load, removeAircraft, save, updateAircraft} from './remote';

jest.mock('../../util/appApi', () => ({
  ...jest.requireActual('../../util/appApi'),
  appApiRequest: jest.fn(),
}));
// The profile goes through the API only; the database is locked for it
jest.mock('firebase/database', () => ({get: jest.fn(), set: jest.fn(), update: jest.fn()}));
jest.mock('../../util/firebase', () => ({__esModule: true, default: jest.fn(() => 'database-ref')}));

const request = appApiRequest as jest.Mock;

const PROFILE = {
  firstname: 'Hans',
  aircrafts: [{immatriculation: 'HB/KOF', aircraftType: 'C172', mtow: 1043, aircraftCategory: 'Flugzeug'}],
};
const AIRCRAFT = {immatriculation: 'HBKOF', aircraftType: 'C172', mtow: 1043, aircraftCategory: 'Flugzeug'};

// The request of the first call: method, path, token and body (undefined
// for none)
const sent = () => {
  const [method, path, token, body] = request.mock.calls[0];
  return {method, path, token, body};
};

// Each function with a call of it
const CALLS: Array<[string, () => Promise<unknown>]> = [
  ['load', () => load('id-token')],
  ['save', () => save('id-token', {firstname: 'Hans'})],
  ['acceptPrivacyPolicy', () => acceptPrivacyPolicy('id-token')],
  ['addAircraft', () => addAircraft('id-token', AIRCRAFT)],
  ['updateAircraft', () => updateAircraft('id-token', 'HBKOF', AIRCRAFT)],
  ['removeAircraft', () => removeAircraft('id-token', 'HBKOF')],
];

describe('modules', () => {
  describe('profile/remote', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      request.mockResolvedValue({profile: PROFILE});
    });

    it('loads the own profile', async () => {
      expect(await load('id-token')).toEqual(PROFILE);
      expect(request).toHaveBeenCalledTimes(1);
      expect(sent()).toEqual({method: 'GET', path: 'users/me/profile', token: 'id-token', body: undefined});
    });

    it('saves the given fields with PATCH', async () => {
      const fields = {memberNr: null, email: 'hans@example.com', firstname: 'Hans', lastname: null, phone: null};

      expect(await save('id-token', fields)).toEqual(PROFILE);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith('PATCH', 'users/me/profile', 'id-token', fields);
    });

    it('records the acceptance of the privacy policy without a body', async () => {
      expect(await acceptPrivacyPolicy('id-token')).toEqual(PROFILE);
      expect(sent()).toEqual({
        method: 'POST',
        path: 'users/me/profile/privacy-policy-acceptance',
        token: 'id-token',
        body: undefined,
      });
    });

    it('adds an aircraft', async () => {
      expect(await addAircraft('id-token', AIRCRAFT)).toEqual(PROFILE);
      expect(request).toHaveBeenCalledWith('POST', 'users/me/profile/aircrafts', 'id-token', AIRCRAFT);
    });

    it('changes the aircraft of a registration', async () => {
      expect(await updateAircraft('id-token', 'HBKOF', AIRCRAFT)).toEqual(PROFILE);
      expect(request).toHaveBeenCalledWith('PUT', 'users/me/profile/aircrafts/HBKOF', 'id-token', AIRCRAFT);
    });

    it('removes the aircraft of a registration without a body', async () => {
      expect(await removeAircraft('id-token', 'HBKOF')).toEqual(PROFILE);
      expect(sent()).toEqual({
        method: 'DELETE',
        path: 'users/me/profile/aircrafts/HBKOF',
        token: 'id-token',
        body: undefined,
      });
    });

    // Dots stay as they are: '..' would be a dot segment that URLs drop,
    // which is why the server takes no registration of dots only
    // (functions/account/domain/profile.js)
    it('encodes the registration as one path segment', async () => {
      await updateAircraft('id-token', 'HB/KOF', AIRCRAFT);
      await removeAircraft('id-token', 'HB/KOF');
      await removeAircraft('id-token', 'HB.KOF');
      await removeAircraft('id-token', '..');

      expect(request.mock.calls.map(call => call[1])).toEqual([
        'users/me/profile/aircrafts/HB%2FKOF',
        'users/me/profile/aircrafts/HB%2FKOF',
        'users/me/profile/aircrafts/HB.KOF',
        'users/me/profile/aircrafts/..',
      ]);
    });

    it('never reads or writes the database', async () => {
      for (const [, run] of CALLS) {
        await run().catch(() => undefined);
      }

      expect(get).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(CALLS.length);
    });

    it.each(CALLS)('%s answers the profile of the answer', async (_, run) => {
      request.mockResolvedValue({profile: {firstname: 'Erika'}, other: 'ignored'});

      expect(await run()).toEqual({firstname: 'Erika'});
    });

    it.each(CALLS)('%s throws on an answer without a profile', async (_, run) => {
      for (const answer of [{}, {profile: null}, {profile: 'Hans'}, {profile: ['Hans']}]) {
        request.mockResolvedValueOnce(answer);
        await expect(run()).rejects.toThrow('Malformed profile answer');
      }
    });

    it.each(CALLS)('%s passes a refusal of the API on', async (_, run) => {
      const refusal = new AppApiError('Failed: 403', 403, 'shared-session');
      request.mockRejectedValue(refusal);

      await expect(run()).rejects.toBe(refusal);
    });
  });
});
