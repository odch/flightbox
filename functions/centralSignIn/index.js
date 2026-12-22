'use strict';

// The web app's silent sign-in through the central login (the Flightbox
// account, odch/flightbox-app): a pilot signed in there is signed in here
// without a page (src/util/centralSignIn), and so is a pilot coming with a
// sign-in token of the pilot app, who then gets the pilot app's profile
// with the link's profile token. A pilot signed in here already whose
// profile is empty gets it with the login's answer to the web app.
// Hexagonal, as functions/pilotApp:
//   domain/       the requests' shapes, the rejection, the pilot app's
//                 profile as this instance keeps it
//   application/  the use cases
//   adapters/     the login's endpoints, its ID tokens, the link's sign-in
//                 and profile tokens, the sign-in tokens used, Firebase
//                 Auth, the pilot app's profile endpoint, /profiles in the
//                 database
//   http/         the Express routes of the api function

const { registerCentralSignInRoutes } = require('./http/centralSignInRoutes');

module.exports = { registerCentralSignInRoutes };
