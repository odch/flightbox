import {createHashHistory} from 'history';
import {applyShortLink} from './util/shortLink';
import {captureCentralSignInCallback} from './util/centralSignIn';

// The history reads the location once, when it is created
applyShortLink();
captureCentralSignInCallback();

export const history = createHashHistory();
