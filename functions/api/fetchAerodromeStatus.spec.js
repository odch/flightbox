'use strict';

const fetchAerodromeStatus = require('./fetchAerodromeStatus');

describe('functions/api/fetchAerodromeStatus', () => {
  const makeFirebase = (val) => ({
    ref: jest.fn().mockReturnValue({
      orderByChild: jest.fn().mockReturnThis(),
      limitToLast: jest.fn().mockReturnThis(),
      once: jest.fn().mockResolvedValue({ val: () => val }),
    }),
  });

  const timestamp = new Date('2026-01-15T10:00:00Z').getTime();
  const fetchWith = (record) => fetchAerodromeStatus(makeFirebase({ abc: { status: 'open', timestamp, details: 'All clear', ...record } }));

  it('returns status, time, message and the name of who set it', async () => {
    const result = await fetchWith({
      by: 'uid-123',
      uid: 'uid-123',
      firstname: 'Hans',
      lastname: 'Meier',
      email: 'hans@example.ch',
    });

    expect(result).toEqual({
      status: 'open',
      last_update_date: '2026-01-15T10:00:00.000Z',
      last_update_by: 'Hans Meier',
      message: 'All clear',
    });
  });

  it('never answers the uid or the e-mail address', async () => {
    const result = await fetchWith({
      by: 'uid-123',
      uid: 'uid-123',
      firstname: 'Hans',
      lastname: 'Meier',
      email: 'hans@example.ch',
    });

    expect(result.last_update_user).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/uid-123|hans@example\.ch/);
  });

  it('takes one of the names when the other is missing', async () => {
    expect((await fetchWith({ by: 'uid-123', uid: 'uid-123', firstname: ' Hans ', lastname: null })).last_update_by).toBe('Hans');
    expect((await fetchWith({ by: 'uid-123', uid: 'uid-123', firstname: '', lastname: 'Meier' })).last_update_by).toBe('Meier');
  });

  it('keeps a stored name in by for records without names', async () => {
    const result = await fetchWith({ by: 'Hans Meier' });
    expect(result.last_update_by).toBe('Hans Meier');
  });

  it('answers an empty last_update_by when by is the uid', async () => {
    const result = await fetchWith({ by: 'uid-123', uid: 'uid-123', firstname: null, lastname: null, email: null });

    expect(result).toEqual({
      status: 'open',
      last_update_date: '2026-01-15T10:00:00.000Z',
      last_update_by: '',
      message: 'All clear',
    });
  });

  it('answers an empty last_update_by when by is an e-mail address (older records)', async () => {
    const result = await fetchWith({ by: 'pilot@example.com' });

    expect(result).toEqual({
      status: 'open',
      last_update_date: '2026-01-15T10:00:00.000Z',
      last_update_by: '',
      message: 'All clear',
    });
  });

  it('returns empty object when no data exists', async () => {
    const firebase = makeFirebase(null);
    const result = await fetchAerodromeStatus(firebase);
    expect(result).toEqual({});
  });

  it('queries /status ref ordered by timestamp limited to last 1', async () => {
    const mockRef = {
      orderByChild: jest.fn().mockReturnThis(),
      limitToLast: jest.fn().mockReturnThis(),
      once: jest.fn().mockResolvedValue({ val: () => null }),
    };
    const firebase = { ref: jest.fn().mockReturnValue(mockRef) };

    await fetchAerodromeStatus(firebase);

    expect(firebase.ref).toHaveBeenCalledWith('/status');
    expect(mockRef.orderByChild).toHaveBeenCalledWith('timestamp');
    expect(mockRef.limitToLast).toHaveBeenCalledWith(1);
  });
});
