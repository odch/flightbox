/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { getAuth } = require('firebase-admin/auth');
const operatorCheck = require('./index');
const { registerOperatorCheckRoutes } = require('./http/operatorCheckRoutes');
const { requireOperatorCheckForActions } = require('./http/actionGate');

describe('functions', () => {
  describe('movementDetections/index', () => {
    it('exports the operator check routes and the action gate', () => {
      expect(operatorCheck.registerOperatorCheckRoutes).toBe(registerOperatorCheckRoutes);
      expect(operatorCheck.requireOperatorCheckForActions).toBe(requireOperatorCheckForActions);
    });

    it('touches neither the database nor the auth when loaded', () => {
      expect(getDatabase).not.toHaveBeenCalled();
      expect(getAuth).not.toHaveBeenCalled();
    });
  });
});
