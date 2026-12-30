// The same rules as on the server (functions/settings/domain/privacyPolicy.js)
export const MAX_LENGTHS = {
  operator: 200,
  address: 300,
  email: 254,
  additions: 3000,
};

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>".]+$/;

export interface PrivacyPolicyValues {
  operator?: string;
  address?: string;
  email?: string;
  // The values of a single select
  customs?: 'yes' | 'no';
  additions?: string;
}

const trimmed = (value?: string) => (value || '').trim();

export function isWebAddress(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.username === '' && url.password === '';
  } catch (e) {
    return false;
  }
}

/** The keys of the messages (privacyPolicy.errors) by field */
export function validatePrivacyPolicy(values: PrivacyPolicyValues): Record<string, string> {
  const errors: Record<string, string> = {};
  (['operator', 'address', 'email'] as const).forEach(field => {
    if (trimmed(values[field]) === '') {
      errors[field] = 'required';
    }
  });
  if (!errors.email && !EMAIL.test(trimmed(values.email))) {
    errors.email = 'email';
  }
  return errors;
}
