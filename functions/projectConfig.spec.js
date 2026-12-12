'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn() }));

const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('firebase-functions/logger');
const { loadProjectConfig, readDeployedFeatures } = require('./projectConfig');

const DISABLED = { reportApiEnabled: false, movementWritesViaApi: false, movementDetectionEnabled: false };

const CONFIG = {
  project: 'lsze',
  env: 'test',
  firebaseProjectId: 'lsze-test',
  reportApiEnabled: true,
  movementWritesViaApi: false,
  memberManagement: false,
  aerodrome: { ICAO: 'LSZE', runways: [{ name: '12', type: 'A' }] },
};

describe('functions', () => {
  describe('projectConfig', () => {
    let dir;
    let file;

    beforeEach(() => {
      jest.clearAllMocks();
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-config-'));
      file = path.join(dir, 'project-config.generated.json');
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('returns the config generated for the running project', () => {
      fs.writeFileSync(file, JSON.stringify(CONFIG));
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } })).toEqual(CONFIG);
      expect(loadProjectConfig({ file, env: { FIREBASE_CONFIG: '{"projectId":"lsze-test"}' } })).toEqual(CONFIG);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('returns a config that enables only movement writes via the API for the running project', () => {
      const writesOnly = { ...CONFIG, reportApiEnabled: false, movementWritesViaApi: true };
      fs.writeFileSync(file, JSON.stringify(writesOnly));
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } })).toEqual(writesOnly);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('disables movement writes via the API for a config generated for another project', () => {
      fs.writeFileSync(file, JSON.stringify({ ...CONFIG, reportApiEnabled: false, movementWritesViaApi: true }));
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-prod' } })).toEqual(DISABLED);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('returns a config without any feature flag, e.g. with centralLogin only', () => {
      const centralLogin = { issuer: 'https://app.example.ch', jwksUri: 'https://app.example.ch/jwks', audience: 'flightbox-lszm-test' };
      const loginOnly = { ...CONFIG, reportApiEnabled: false, movementWritesViaApi: false, centralLogin };
      fs.writeFileSync(file, JSON.stringify(loginOnly));
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } })).toEqual(loginOnly);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('passes a non-true flag on as it is (the features check for true)', () => {
      const config = { ...CONFIG, reportApiEnabled: false, movementWritesViaApi: 'true' };
      fs.writeFileSync(file, JSON.stringify(config));
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } }).movementWritesViaApi).toBe('true');
    });

    it('disables the features for a config generated for another project', () => {
      fs.writeFileSync(file, JSON.stringify(CONFIG));
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-prod' } })).toEqual(DISABLED);
      expect(loadProjectConfig({ file, env: {} })).toEqual(DISABLED);
      expect(logger.error).toHaveBeenCalledTimes(2);
    });

    it('disables the features silently when the file is missing locally', () => {
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } })).toEqual(DISABLED);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('logs a missing file in a deployed function, not in the emulator', () => {
      const env = { GCLOUD_PROJECT: 'lsze-test', K_SERVICE: 'api' };
      expect(loadProjectConfig({ file, env })).toEqual(DISABLED);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(loadProjectConfig({ file, env: { ...env, FUNCTIONS_EMULATOR: 'true' } })).toEqual(DISABLED);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('disables the features for a file that is not a config', () => {
      fs.writeFileSync(file, '{"firebaseProjectId":');
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } })).toEqual(DISABLED);
      expect(logger.error).toHaveBeenCalledTimes(1);
      ['null', '[]', '"lsze-test"'].forEach(content => {
        fs.writeFileSync(file, content);
        expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } })).toEqual(DISABLED);
      });
      expect(logger.error).toHaveBeenCalledTimes(4);
    });

    it('checks the project also when no feature is enabled', () => {
      const config = { ...CONFIG, reportApiEnabled: false, movementWritesViaApi: false };
      fs.writeFileSync(file, JSON.stringify(config));
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-prod' } })).toEqual(DISABLED);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } })).toEqual(config);
    });

    it('returns a report-only config unchanged (with its movementDetectionEnabled: false)', () => {
      const reportOnly = { ...CONFIG, movementDetectionEnabled: false };
      fs.writeFileSync(file, JSON.stringify(reportOnly));
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } })).toEqual(reportOnly);
    });

    it('loads when only movementDetectionEnabled is set, still checking the project', () => {
      const detectionOnly = { ...CONFIG, reportApiEnabled: false, movementDetectionEnabled: true, movementDetection: {} };
      fs.writeFileSync(file, JSON.stringify(detectionOnly));
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-test' } })).toEqual(detectionOnly);
      expect(loadProjectConfig({ file, env: { GCLOUD_PROJECT: 'lsze-prod' } })).toEqual(DISABLED);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    describe('readDeployedFeatures', () => {
      it('is false without a file', () => {
        expect(readDeployedFeatures({ file })).toEqual({ movementDetectionEnabled: false });
      });

      it('is false for a file that is not JSON or not an object', () => {
        fs.writeFileSync(file, '{"movementDetectionEnabled":');
        expect(readDeployedFeatures({ file })).toEqual({ movementDetectionEnabled: false });
        fs.writeFileSync(file, 'null');
        expect(readDeployedFeatures({ file })).toEqual({ movementDetectionEnabled: false });
      });

      it('is true for the flag without checking the project', () => {
        fs.writeFileSync(file, JSON.stringify({ ...CONFIG, firebaseProjectId: 'other-project', movementDetectionEnabled: true }));
        expect(readDeployedFeatures({ file })).toEqual({ movementDetectionEnabled: true });
      });

      it('is false when the flag is absent or not exactly true', () => {
        fs.writeFileSync(file, JSON.stringify(CONFIG));
        expect(readDeployedFeatures({ file })).toEqual({ movementDetectionEnabled: false });
        fs.writeFileSync(file, JSON.stringify({ ...CONFIG, movementDetectionEnabled: 'true' }));
        expect(readDeployedFeatures({ file })).toEqual({ movementDetectionEnabled: false });
      });

      it('reads the generated file next to the module by default and never throws', () => {
        expect(() => readDeployedFeatures()).not.toThrow();
        expect(typeof readDeployedFeatures().movementDetectionEnabled).toBe('boolean');
      });
    });
  });
});
