'use strict';

const { requestId } = require('../../api/http/requestId');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { appConfigOf } = require('../domain/appConfig');

const CONFIG_PATHS = ['/app/config', '/api/app/config'];

// The same for every caller and changed only by a deploy.
const CONFIG_CACHE_CONTROL = 'public, max-age=300';

// Built on first use: a config without the fields must not break loading
// the api function, only this route (500, logged).
function lazyAppConfig(config) {
  let appConfig;
  return () => {
    if (!appConfig) {
      appConfig = appConfigOf(config);
    }
    return appConfig;
  };
}

function configHandler(appConfig) {
  return asyncRoute(async (req, res) => {
    const body = appConfig();
    res.set('Cache-Control', CONFIG_CACHE_CONTROL);
    res.status(200).json(body);
  });
}

/**
 * The routes of the pilot app (odch/flightbox-app), also under /api:
 * GET /app/config, public: the instance's configuration
 * (domain/appConfig.js). Errors in the envelope of
 * functions/api/http/errors.js.
 */
function registerPilotAppRoutes(app, config) {
  app.get(CONFIG_PATHS, requestId, configHandler(lazyAppConfig(config)));
}

module.exports = { registerPilotAppRoutes, CONFIG_PATHS };
