import {getIdToken} from './firebase';
import {findAerodrome, loadAerodromes} from './referenceDataApi';

// The aerodromes by ICAO code, through the API (functions/referenceData)
export async function fetch(): Promise<Record<string, any>> {
  const aerodromes: Record<string, any> = {};
  (await loadAerodromes(await getIdToken())).forEach(({icao, ...fields}) => {
    aerodromes[icao] = fields;
  });
  return aerodromes;
}

// Whether the pilot has to confirm the location: it is no known aerodrome,
// or that could not be checked
export async function isUnknown(key: string): Promise<boolean> {
  try {
    return (await findAerodrome(key, await getIdToken())) === null;
  } catch (e) {
    return true;
  }
}
