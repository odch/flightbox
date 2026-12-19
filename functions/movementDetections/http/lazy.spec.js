/** @jest-environment node */
'use strict';

const { lazy } = require('./lazy');

describe('functions', () => {
  describe('movementDetections/http/lazy', () => {
    it('builds nothing until the first call', () => {
      const build = jest.fn(() => ({ store: true }));
      lazy(build);
      expect(build).not.toHaveBeenCalled();
    });

    it('builds on the first call only and returns the same value after', () => {
      const value = { store: true };
      const build = jest.fn(() => value);
      const get = lazy(build);
      expect(get()).toBe(value);
      expect(get()).toBe(value);
      expect(get()).toBe(value);
      expect(build).toHaveBeenCalledTimes(1);
    });

    it('keeps separate values per helper', () => {
      const a = lazy(() => ({ name: 'a' }));
      const b = lazy(() => ({ name: 'b' }));
      expect(a().name).toBe('a');
      expect(b().name).toBe('b');
    });

    it('builds again after a build that threw', () => {
      const build = jest.fn()
        .mockImplementationOnce(() => { throw new Error('no config'); })
        .mockImplementation(() => 'built');
      const get = lazy(build);
      expect(() => get()).toThrow('no config');
      expect(get()).toBe('built');
      expect(build).toHaveBeenCalledTimes(2);
    });
  });
});
