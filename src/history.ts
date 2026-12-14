import {createHashHistory} from 'history';
import {applyShortLink} from './util/shortLink';
import {captureCentralSignInCallback, captureCentralSignInRequest} from './util/centralSignIn';

// The history reads the location once, when it is created. The sign-in
// request first: a short link drops the query.
captureCentralSignInRequest();
applyShortLink();
captureCentralSignInCallback();

export const history = createHashHistory();
