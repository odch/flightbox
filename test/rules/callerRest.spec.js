/**
 * @jest-environment node
 */
'use strict';

const { createCallerRestClient, RulesRejectedError } = require('./callerRest');

const PILOT = { uid: 'pilot-uid', token: { email: 'pilot@example.com', email_verified: true } };

function fakeFetch(status, body) {
  return jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
}

describe('test/rules/callerRest', () => {
  const clientWith = fetchImpl => createCallerRestClient({ namespace: 'demo-ns', host: '127.0.0.1:9000', fetchImpl });

  it('reads as the caller from the emulator namespace, the query JSON-encoded', async () => {
    const fetchImpl = fakeFetch(200, { a: 1 });

    expect(await clientWith(fetchImpl).read('departures', { orderBy: 'dateTime', limitToFirst: 2 }, PILOT)).toEqual({ a: 1 });
    const [url, options] = fetchImpl.mock.calls[0];
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe('http://127.0.0.1:9000/departures.json');
    expect(parsed.searchParams.get('ns')).toBe('demo-ns');
    expect(JSON.parse(parsed.searchParams.get('auth_variable_override'))).toEqual(PILOT);
    expect(parsed.searchParams.get('orderBy')).toBe('"dateTime"');
    expect(parsed.searchParams.get('limitToFirst')).toBe('2');
    expect(options.method).toBe('GET');
    expect(options.headers.Authorization).toBe('Bearer owner');
  });

  it('writes as the caller and answers what the database answers', async () => {
    const fetchImpl = fakeFetch(200, { name: '-Nnew' });

    expect(await clientWith(fetchImpl).write('POST', 'card-payments', { a: 1 }, PILOT)).toEqual({ name: '-Nnew' });
    const [url, options] = fetchImpl.mock.calls[0];
    expect(JSON.parse(new URL(url).searchParams.get('auth_variable_override'))).toEqual(PILOT);
    expect(options.method).toBe('POST');
    expect(options.body).toBe('{"a":1}');
  });

  it.each([['read'], ['write']])('reports a rules denial of a %s as RulesRejectedError', async operation => {
    const client = clientWith(fakeFetch(401, { error: 'Permission denied' }));

    const error = await (operation === 'read'
      ? client.read('departures', {}, PILOT)
      : client.write('PATCH', 'departures/k', {}, PILOT)).catch(e => e);
    expect(error).toBeInstanceOf(RulesRejectedError);
  });

  it('reports any other failure as a plain error', async () => {
    const error = await clientWith(fakeFetch(400, { error: 'Invalid data' })).write('PUT', 'x', {}, PILOT).catch(e => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RulesRejectedError);
  });

  it.each([[null], [{}], [{ uid: '' }], [undefined]])('never sends a request without a caller (%p)', async authOverride => {
    const fetchImpl = fakeFetch(200, null);

    await expect(clientWith(fetchImpl).read('departures', {}, authOverride)).rejects.toThrow(TypeError);
    await expect(clientWith(fetchImpl).write('PUT', 'departures/k', {}, authOverride)).rejects.toThrow(TypeError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
