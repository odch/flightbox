'use strict';

const mockTriggers = {};

jest.mock('firebase-functions/v2/database', () => ({
  onValueWritten: jest.fn((options, handler) => {
    mockTriggers[options.ref] = { options, handler };
    return handler;
  }),
}));

jest.mock('firebase-functions/v2', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('firebase-functions/params', () => ({
  defineString: jest.fn(name => ({ name })),
}));

const mockRef = jest.fn();
jest.mock('firebase-admin/database', () => ({
  getDatabase: jest.fn(() => ({ ref: mockRef })),
}));

global.fetch = jest.fn();

require('./privacyPolicyUrlTrigger');

const PAGE = 'https://lspl.flightbox.aero/#/privacy';
const REFS = ['/settings/privacyPolicyUrl', '/settings/privacyPolicy/publishedAt'];

describe('functions/customs/privacyPolicyUrlTrigger', () => {
  let stored;
  let statusSet;

  beforeEach(() => {
    jest.clearAllMocks();
    statusSet = jest.fn().mockResolvedValue(undefined);
    stored = {
      '/settings/customsDeclarationApp': {
        baseUrl: 'https://customs.example.com', aerodrome: 'LSPL', accessToken: 'tok123',
      },
      '/settings/privacyPolicyUrl': PAGE,
    };
    mockRef.mockImplementation(path => ({
      once: jest.fn().mockResolvedValue({ val: () => (path in stored ? stored[path] : null) }),
      set: value => statusSet(path, value),
    }));
    global.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ url: PAGE }) });
  });

  const pushedBody = () => JSON.parse(global.fetch.mock.calls[0][1].body);

  // no failure policy: deploying one requires --force, which CI doesn't pass
  it('listens on the link and on the publishing, without retries', () => {
    expect(Object.keys(mockTriggers)).toEqual(REFS);
    REFS.forEach(ref => expect(mockTriggers[ref].options).toEqual({
      region: '{{ params.RTDB_REGION }}',
      instance: '{{ params.RTDB_INSTANCE }}',
      ref,
    }));
  });

  it.each(REFS)('pushes the stored link to the customs app: %s', async ref => {
    await mockTriggers[ref].handler({});

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(
      'https://customs.example.com/api/privacy-policy-url?ad=LSPL',
      {
        method: 'PUT',
        headers: { Authorization: 'Bearer tok123', 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: PAGE }),
      }
    );
    expect(statusSet).toHaveBeenCalledWith('/settings/customsSyncStatus/privacyPolicyUrl', {
      status: 'ok', timestamp: expect.any(String),
    });
  });

  it.each([
    ['a removed link', null],
    ['what is no web address', 'javascript:alert(1)'],
  ])('removes the link of the customs app for %s', async (_, value) => {
    stored['/settings/privacyPolicyUrl'] = value;

    await mockTriggers[REFS[0]].handler({});

    expect(pushedBody()).toEqual({ url: null });
  });

  it('does nothing where no customs app is set up', async () => {
    delete stored['/settings/customsDeclarationApp'];

    await mockTriggers[REFS[0]].handler({});

    expect(global.fetch).not.toHaveBeenCalled();
    expect(statusSet).not.toHaveBeenCalled();
  });
});
