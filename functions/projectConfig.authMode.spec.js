/** @jest-environment node */
'use strict';

// FA4: functions/index.js chooses its exports by the auth mode when it
// loads, as it does for the movement detection: from readDeployedFeatures
// (the generated file, without the project check: deploy discovery may run
// without GCLOUD_PROJECT). It carries `firebaseAuth: false` exactly where
// the generated config has the boolean false; everywhere else Firebase
// Authentication stays on (no `false`; projectConfig.spec.js keeps the
// key absent there). The handlers decide by loadProjectConfig, as the API
// does (api/http/authMode.js).

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));

const fs = require('fs');
const os = require('os');
const path = require('path');
const { readDeployedFeatures } = require('./projectConfig');

const CONFIG = { project: 'lspl', env: 'test', firebaseProjectId: 'lspl-test', centralLoginOnly: true };

describe('functions', () => {
  describe('projectConfig readDeployedFeatures: the auth mode (FA4)', () => {
    let dir;
    let file;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa4-config-'));
      file = path.join(dir, 'project-config.generated.json');
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('carries firebaseAuth: false where the config has the boolean false, without checking the project', () => {
      fs.writeFileSync(file, JSON.stringify({ ...CONFIG, firebaseProjectId: 'other-project', firebaseAuth: false }));
      expect(readDeployedFeatures({ file })).toEqual(expect.objectContaining({ firebaseAuth: false, movementDetectionEnabled: false }));
    });

    it('keeps the movement detection flag beside it', () => {
      fs.writeFileSync(file, JSON.stringify({ ...CONFIG, firebaseAuth: false, movementDetectionEnabled: true }));
      expect(readDeployedFeatures({ file })).toEqual(expect.objectContaining({ firebaseAuth: false, movementDetectionEnabled: true }));
    });

    it.each([
      ['absent', {}],
      ['true', { firebaseAuth: true }],
      ['the string "false"', { firebaseAuth: 'false' }],
      ['null', { firebaseAuth: null }],
      ['0', { firebaseAuth: 0 }],
    ])('never carries false where the value is %s', (label, switchOf) => {
      fs.writeFileSync(file, JSON.stringify({ ...CONFIG, ...switchOf }));
      expect(readDeployedFeatures({ file }).firebaseAuth).not.toBe(false);
    });

    it('never carries false without a readable file', () => {
      expect(readDeployedFeatures({ file }).firebaseAuth).not.toBe(false);
      fs.writeFileSync(file, '{"firebaseAuth": false');
      expect(readDeployedFeatures({ file }).firebaseAuth).not.toBe(false);
      fs.writeFileSync(file, 'null');
      expect(readDeployedFeatures({ file }).firebaseAuth).not.toBe(false);
    });
  });
});
