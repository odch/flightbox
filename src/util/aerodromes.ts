import {getIdToken} from './firebase';
import {findAerodrome} from './referenceDataApi';

// Whether the pilot has to confirm the location: it is no known aerodrome,
// or that could not be checked
export async function isUnknown(key: string): Promise<boolean> {
  try {
    return (await findAerodrome(key, await getIdToken())) === null;
  } catch (e) {
    return true;
  }
}
