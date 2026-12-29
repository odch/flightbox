import objectToArray from '../../util/objectToArray';

// What the privacy policy tells about this Flightbox and the project's
// configuration knows, so nobody has to enter it (or can get it wrong)
export interface PrivacyPolicyFacts {
  aerodromeName: string;
  // Pilots sign in with their e-mail address and see their own movements;
  // elsewhere the logins are shared and see all (loginForm)
  personalLogins: boolean;
  // Pilots sign in with their Flightbox account, for which Open Digital
  // is responsible
  flightboxAccount: boolean;
  // The sign-in with Firebase Authentication (USA)
  firebaseAuth: boolean;
  ppr: boolean;
  members: boolean;
  // Landing fees paid by invoice, to a recipient the pilot chooses
  invoices: boolean;
  // Card terminal or online payment, both through Stripe
  stripe: boolean;
}

const STRIPE_METHODS = ['card', 'checkout'];

const methodName = (method: unknown) =>
  method !== null && typeof method === 'object' ? (method as { name?: unknown }).name : method;

export function privacyPolicyFacts(conf: FlightboxConf = __CONF__): PrivacyPolicyFacts {
  const paymentMethods = objectToArray<unknown>(conf.paymentMethods || {}).map(methodName);
  return {
    aerodromeName: conf.aerodrome.name,
    personalLogins: conf.loginForm === 'email',
    flightboxAccount: typeof __CENTRAL_SIGN_IN__ !== 'undefined' && !!__CENTRAL_SIGN_IN__,
    firebaseAuth: conf.firebaseAuth !== false,
    ppr: conf.ppr === true,
    members: conf.memberManagement === true,
    invoices: paymentMethods.includes('invoice'),
    stripe: paymentMethods.some(method => STRIPE_METHODS.includes(method as string)),
  };
}
