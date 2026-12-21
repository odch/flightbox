import { signInTokenOf } from './authMode';

// The `auth` function's sign-ins answer what the build's mode signs in
// with (util/authMode.ts signInTokenOf): a Firebase custom token, or a
// session in session mode (firebaseAuth: false). Anything else gives
// undefined: no sign-in. Never logged.
const post = (data?: object): Promise<string> =>
  new Promise((resolve, reject) => {
    fetch(`https://europe-west1-${__FIREBASE_PROJECT_ID__}.cloudfunctions.net/auth`, {
      method: 'POST',
      headers: new Headers({
        'Content-Type': 'application/json'
      }),
      body: data ? JSON.stringify(data) : null
    }).then(response => {
      response.json().then(json => resolve(signInTokenOf(json) as string));
    }).catch(e => {
      reject(e);
    });
  });


export const loadCredentialsToken = (credentials: object): Promise<string> =>
  post(Object.assign({}, credentials, {
    mode: 'static'
  }));

export const loadGuestToken = (queryToken: string): Promise<string> =>
  post({
    mode: 'guest_token',
    token: queryToken
  });

export const loadKioskToken = (queryToken: string): Promise<string> =>
  post({
    mode: 'kiosk_token',
    token: queryToken
  });
