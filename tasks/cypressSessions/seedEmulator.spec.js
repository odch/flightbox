/** @jest-environment node */
// The seed writer of the session run writes only to the database emulator
// of this machine, and only to the namespace of projects/cypress-sessions.json.
const { target } = require('./seedEmulator');

describe('tasks/cypressSessions/seedEmulator (FA6)', () => {
  it('targets the emulator and the namespace of the project', () => {
    const { host, namespace } = target({ FIREBASE_DATABASE_EMULATOR_HOST: '127.0.0.1:9000' });

    expect(host).toBe('127.0.0.1:9000');
    expect(namespace).toBe('demo-cypress-sessions-default-rtdb');
  });

  it.each([
    [undefined],
    [''],
    ['cypress-testing-eu.europe-west1.firebasedatabase.app'],
    ['example.com:9000'],
    ['127.0.0.1.example.com:9000'],
  ])('refuses the emulator host %p', (host) => {
    expect(() => target({ FIREBASE_DATABASE_EMULATOR_HOST: host })).toThrow(/FIREBASE_DATABASE_EMULATOR_HOST/);
  });

  it('refuses an emulator on another port than the project names', () => {
    expect(() => target({ FIREBASE_DATABASE_EMULATOR_HOST: '127.0.0.1:9361' })).toThrow(/firebaseDatabaseUrl/);
  });
});
