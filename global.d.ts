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
declare var __CONF__: any;
declare var __THEME__: string;
declare var __FIREBASE_PROJECT_ID__: string;
declare var __FIREBASE_DATABASE_NAME__: string;
declare var __FIREBASE_DATABASE_URL__: string;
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
