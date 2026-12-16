/** @jest-environment node */
'use strict';

const { sendMessage, listMessages, removeMessage } = require('./messages');

const memoryStore = (stored = null) => ({
  loadAll: jest.fn(async () => stored),
  add: jest.fn(async () => '-NEW'),
  remove: jest.fn(async () => undefined),
});

describe('functions', () => {
  describe('messages/application/messages', () => {
    it('stores a valid message with the time', async () => {
      const store = memoryStore();
      const result = await sendMessage({
        store,
        input: { name: 'Max', email: 'max@example.com', message: 'Hallo' },
        now: () => 1765000000000,
      });

      expect(result).toEqual({ ok: true, key: '-NEW' });
      expect(store.add).toHaveBeenCalledWith({
        name: 'Max',
        email: 'max@example.com',
        message: 'Hallo',
        timestamp: 1765000000000,
        negativeTimestamp: -1765000000000,
      });
    });

    it('stores nothing of an invalid message', async () => {
      const store = memoryStore();
      const result = await sendMessage({ store, input: { name: 'Max' }, now: () => 1 });

      expect(result).toEqual({
        ok: false,
        validationErrors: [{ field: 'email', reason: 'required' }, { field: 'message', reason: 'required' }],
      });
      expect(store.add).not.toHaveBeenCalled();
    });

    it('lists the stored messages', async () => {
      const store = memoryStore({ '-A1': { name: 'Max', email: 'max@example.com', message: 'Hallo', timestamp: 1 } });
      expect(await listMessages({ store })).toEqual({
        ok: true,
        messages: [{ key: '-A1', name: 'Max', email: 'max@example.com', message: 'Hallo', timestamp: 1 }],
      });
    });

    it('removes a message', async () => {
      const store = memoryStore();
      expect(await removeMessage({ store, key: '-A1' })).toEqual({ ok: true });
      expect(store.remove).toHaveBeenCalledWith('-A1');
    });
  });
});
