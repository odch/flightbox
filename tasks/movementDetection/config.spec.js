/** @jest-environment node */
'use strict';

const { loadJobConfig, listJobTargets } = require('./config');
const { lszeServerConfig, lszeDetectionConfig } = require('./testing/lszeConfig');

describe('tasks', () => {
  describe('movementDetection/config', () => {
    it('returns the job view of an enabled config', () => {
      const build = jest.fn(() => lszeServerConfig());
      expect(loadJobConfig({ project: 'lsze', env: 'test', build })).toEqual({
        enabled: true,
        icao: 'LSZE',
        firebaseProjectId: 'lsze-test',
        detection: lszeDetectionConfig(),
      });
      expect(build).toHaveBeenCalledWith('lsze', 'test');
    });

    it('reports a disabled config', () => {
      const build = () => lszeServerConfig({ enabled: false });
      expect(loadJobConfig({ project: 'lsze', env: 'test', build })).toMatchObject({ enabled: false, detection: undefined });
    });

    it('throws on a Firebase project mismatch', () => {
      const build = () => lszeServerConfig();
      expect(() => loadJobConfig({ project: 'lsze', env: 'test', expectFirebaseProject: 'lsze-prod', build }))
        .toThrow(/is for Firebase project "lsze-test", not "lsze-prod"/);
      expect(loadJobConfig({ project: 'lsze', env: 'test', expectFirebaseProject: 'lsze-test', build }).enabled).toBe(true);
    });

    it('passes validation errors on', () => {
      const build = () => {
        throw new Error('Invalid server config');
      };
      expect(() => loadJobConfig({ project: 'lsze', env: 'test', build })).toThrow('Invalid server config');
    });

    it('reads the real project files by default', () => {
      expect(loadJobConfig({ project: 'lspv', env: 'test' })).toMatchObject({ enabled: false, icao: 'LSPV' });
      expect(() => loadJobConfig({ project: 'lsze', env: 'test', expectFirebaseProject: 'lsze-prod' }))
        .toThrow(/not "lsze-prod"/);
    });

    it('lsze/test is enabled with the block', () => {
      const cfg = loadJobConfig({ project: 'lsze', env: 'test', expectFirebaseProject: 'lsze-test' });
      expect(cfg.enabled).toBe(true);
      expect(cfg.icao).toBe('LSZE');
      expect(cfg.detection).toEqual(lszeDetectionConfig());
    });

    it('lsze/production is enabled with the same block', () => {
      const cfg = loadJobConfig({ project: 'lsze', env: 'production', expectFirebaseProject: 'lsze-prod' });
      expect(cfg.enabled).toBe(true);
      expect(cfg.detection).toEqual(lszeDetectionConfig());
    });
    describe('listJobTargets', () => {
      const detection = (overrides = {}) => ({ ...lszeDetectionConfig(), ...overrides });
      const confs = {
        aaaa: {
          movementDetectionEnabled: true,
          environments: { test: {}, production: { movementDetectionEnabled: false } },
        },
        bbbb: {
          environments: { test: { movementDetectionEnabled: true }, production: {} },
        },
        broken: { environments: { test: { firebaseProjectId: '' } } },
        noenv: { movementDetectionEnabled: true, environments: { test: {} } },
      };
      const build = jest.fn((project, env) => {
        const config = lszeServerConfig();
        if (project === 'bbbb') {
          config.movementDetection = detection({ ogn: { enabled: false, airfieldCode: 'LSZE', maxAgeH: 24 } });
        }
        return config;
      });
      const options = { names: () => Object.keys(confs), load: name => confs[name], build };

      beforeEach(() => build.mockClear());

      it('lists the enabled project/env pairs of a source', () => {
        expect(listJobTargets('adsb', options).map(t => t.key)).toEqual(['aaaa_test', 'bbbb_test', 'noenv_test']);
        expect(listJobTargets('ogn', options).map(t => t.key)).toEqual(['aaaa_test', 'noenv_test']);
      });

      it('returns the job config of each target', () => {
        const [first] = listJobTargets('adsb', options);
        expect(first).toEqual({
          key: 'aaaa_test', project: 'aaaa', env: 'test', cfg: loadJobConfig({ project: 'aaaa', env: 'test', build }),
        });
      });

      it('does not validate project/envs without the flag', () => {
        listJobTargets('adsb', options);
        expect(build.mock.calls.map(call => call.join('/'))).toEqual(['aaaa/test', 'bbbb/test', 'noenv/test']);
      });

      it('throws when an enabled config does not validate', () => {
        const failing = () => {
          throw new Error('Invalid server config');
        };
        expect(() => listJobTargets('adsb', { ...options, build: failing })).toThrow('Invalid server config');
      });

      it('reads the real project files by default', () => {
        expect(listJobTargets('adsb').map(t => `${t.project}/${t.env}`))
          .toEqual(['lsze/test', 'lsze/production', 'lszt/test', 'lszt/production']);
        expect(listJobTargets('ogn').map(t => `${t.project}/${t.env}`)).toEqual(['lsze/test', 'lsze/production']);
      });
    });
  });
});
