import {call, put} from 'redux-saga/effects';
import {saveSetting} from './saveSetting';
import {loadSettingValue, saveSettingValue} from './settingsApi';
import {getIdToken} from '../../util/firebase';
import {error} from '../../util/log';

jest.mock('../../util/firebase');
jest.mock('../../util/log', () => ({error: jest.fn()}));

const saving = () => ({type: 'SAVING'});
const loaded = (value: any) => ({type: 'LOADED', payload: {value}});
const saved = () => ({type: 'SAVED'});

describe('modules', () => {
  describe('settings', () => {
    describe('saveSetting', () => {
      beforeEach(() => {
        jest.clearAllMocks();
      });

      it('saves the value and shows the stored one', () => {
        const generator: any = saveSetting('lock-date', 5, {saving, loaded, saved});

        expect(generator.next().value).toEqual(put(saving()));
        expect(generator.next().value).toEqual(call(getIdToken));
        expect(generator.next('id-token').value).toEqual(call(saveSettingValue, 'lock-date', 5, 'id-token'));
        expect(generator.next(5).value).toEqual(put(loaded(5)));
        expect(generator.next().value).toEqual(put(saved()));
        expect(generator.next().done).toBe(true);
      });

      it('loads the stored value again when saving fails', () => {
        const generator: any = saveSetting('movement-retention-days', 0, {saving, loaded, saved});
        generator.next();
        generator.next();
        generator.next('id-token');

        expect(generator.throw(new Error('400')).value)
          .toEqual(call(loadSettingValue, 'movement-retention-days', 'id-token'));
        expect(error).toHaveBeenCalledWith('Failed to save the setting movement-retention-days', expect.any(Error));
        expect(generator.next(365).value).toEqual(put(loaded(365)));
        expect(generator.next().value).toEqual(put(saved()));
        expect(generator.next().done).toBe(true);
      });

      it('ends the saving also when loading again fails', () => {
        const generator: any = saveSetting('lock-date', 5, {saving, loaded, saved});
        generator.next();
        generator.next();
        generator.next('id-token');
        generator.throw(new Error('500'));

        expect(generator.throw(new Error('offline')).value).toEqual(put(saved()));
        expect(error).toHaveBeenCalledTimes(2);
      });
    });
  });
});
