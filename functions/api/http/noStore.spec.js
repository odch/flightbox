/** @jest-environment node */
const { noStore } = require('./noStore');

describe('noStore', () => {
  it('marks the answer as not cacheable before the next handler runs', () => {
    const res = { set: jest.fn() };
    const next = jest.fn(() => {
      expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    });

    noStore({}, res, next);

    expect(next).toHaveBeenCalledTimes(1);
  });
});
