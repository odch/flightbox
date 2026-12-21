/// <reference types="@testing-library/jest-dom" />

declare module '*.png' {
  const value: string;
  export default value;
}

declare module '*.jpg' {
  const value: string;
  export default value;
}

declare module '*.svg' {
  const value: string;
  export default value;
}

declare module '*.eot' {
  const value: string;
  export default value;
}

declare module '*.woff' {
  const value: string;
  export default value;
}

declare module '*.woff2' {
  const value: string;
  export default value;
}

declare module '*.ttf' {
  const value: string;
  export default value;
}

declare module '*.css';
declare module 'moment/locale/*';

declare var __DEV__: boolean;
// The project's configuration merged with the environment's
// (webpack.config.js); untyped but for the keys below.
interface FlightboxConf {
  [key: string]: any;
  // Whether the instance signs in with Firebase Authentication. The build
  // always sets it (absent in the project means true, buildFirebaseAuth in
  // tasks/generateServerConfig.js), but specs stub __CONF__ without it:
  // readers test `=== false` (absent means on). The code reads the
  // constant __FIREBASE_AUTH__ below (src/util/authMode.ts).
  firebaseAuth?: boolean;
}
declare var __CONF__: FlightboxConf;
// The same as __CONF__.firebaseAuth, as a constant of its own that webpack
// evaluates at build time: false (session mode) drops Firebase
// Authentication from the bundle (src/util/firebase.ts). Absent in specs
// that do not set it (test/authMode.js): Firebase mode.
declare var __FIREBASE_AUTH__: boolean;
declare var __THEME__: string;
declare var __FIREBASE_PROJECT_ID__: string;
// The origin of the Cloud Functions (src/util/functionsUrl.ts)
declare var __FUNCTIONS_ORIGIN__: string;
declare var __FIREBASE_API_KEY__: string;
declare var __LANDING_FEES_STRATEGY__: string;
declare var __LANDING_FEES__: any;
declare var __GO_AROUND_FEES__: any;
declare var __CENTRAL_SIGN_IN__: {
  issuer: string;
  jwksUri: string;
  clientId: string;
  redirectUri: string;
  profileUrl?: string;
} | null;
