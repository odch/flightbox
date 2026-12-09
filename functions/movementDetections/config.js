'use strict';

const { isPlainObject } = require('./model');

// The validated `movementDetection` block of the generated project config
// (tasks/generateServerConfig.js), or null when the feature is off. Every
// handler starts with this check.
function getDetectionConfig(projectConfig) {
  return projectConfig
    && projectConfig.movementDetectionEnabled === true
    && isPlainObject(projectConfig.movementDetection)
    ? projectConfig.movementDetection
    : null;
}

module.exports = { getDetectionConfig };
