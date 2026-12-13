'use strict';

// The web app's silent sign-in through the central login (the Flightbox
// account, odch/flightbox-app): a pilot signed in there is signed in here
// without a page (src/util/centralSignIn). Hexagonal, as functions/pilotApp:
//   domain/       the request's shape, the rejection, the pilot app's
//                 profile as this instance keeps it
//   application/  the use case
//   adapters/     the login's endpoints, its ID tokens, Firebase Auth, the
//                 pilot app's profile endpoint, /profiles in the database
//   http/         the Express route of the api function

const { registerCentralSignInRoutes } = require('./http/centralSignInRoutes');

module.exports = { registerCentralSignInRoutes };
