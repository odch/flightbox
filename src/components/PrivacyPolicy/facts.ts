import objectToArray from '../../util/objectToArray';

// What the project's configuration tells about the personal data in this
// Flightbox
export interface PrivacyPolicyFacts {
  members: boolean;
  // Landing fees paid by invoice, to a recipient the pilot chooses
  invoices: boolean;
}

const methodName = (method: unknown) =>
  method !== null && typeof method === 'object' ? (method as { name?: unknown }).name : method;

export function privacyPolicyFacts(conf: FlightboxConf = __CONF__): PrivacyPolicyFacts {
  const paymentMethods = objectToArray<unknown>(conf.paymentMethods || {}).map(methodName);
  return {
    members: conf.memberManagement === true,
    invoices: paymentMethods.includes('invoice'),
  };
}
