import {createVisibilityChannel, isDocumentHidden} from './visibilityChannel';

const setVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => state});
  Object.defineProperty(document, 'hidden', {configurable: true, get: () => state === 'hidden'});
};

const changeVisibility = (state: 'visible' | 'hidden') => {
  setVisibility(state);
  document.dispatchEvent(new Event('visibilitychange'));
};

const takeOne = (channel: any) => new Promise(resolve => channel.take(resolve));

describe('util', () => {
  describe('visibilityChannel', () => {
    afterEach(() => {
      setVisibility('visible');
      jest.restoreAllMocks();
    });

    describe('isDocumentHidden', () => {
      it('is true while the tab is hidden', () => {
        setVisibility('hidden');
        expect(isDocumentHidden()).toBe(true);
      });

      it('is false while the tab is visible', () => {
        setVisibility('visible');
        expect(isDocumentHidden()).toBe(false);
      });
    });

    describe('createVisibilityChannel', () => {
      it('emits true when the tab becomes visible', async () => {
        setVisibility('hidden');
        const channel = createVisibilityChannel();

        changeVisibility('visible');

        await expect(takeOne(channel)).resolves.toBe(true);
        channel.close();
      });

      it('emits nothing when the tab becomes hidden', () => {
        const channel = createVisibilityChannel();
        const taker = jest.fn();
        channel.take(taker);

        changeVisibility('hidden');

        expect(taker).not.toHaveBeenCalled();
        channel.close();
      });

      it('removes its listener when closed', () => {
        const add = jest.spyOn(document, 'addEventListener');
        const remove = jest.spyOn(document, 'removeEventListener');

        const channel = createVisibilityChannel();
        const added = add.mock.calls.filter(([type]) => type === 'visibilitychange');
        expect(added).toHaveLength(1);

        channel.close();

        const removed = remove.mock.calls.filter(([type]) => type === 'visibilitychange');
        expect(removed).toHaveLength(1);
        expect(removed[0][1]).toBe(added[0][1]);
      });
    });
  });
});
