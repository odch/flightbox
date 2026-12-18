import {getIdToken} from '../../util/firebase';
import {appApiRequest} from '../../util/appApi';

// The caller's most frequent aerodromes (ICAO codes, most frequent first,
// without the home aerodrome), counted by the server over the caller's own
// newest movements (GET app/movements/frequent-aerodromes; the owner comes
// from the ID token only). Rejects with an Error for a malformed answer and
// passes the API's refusal on as it is.
export async function loadFrequentAerodromes(): Promise<string[]> {
  const answer = await appApiRequest('GET', 'app/movements/frequent-aerodromes', await getIdToken());
  const aerodromes = answer && answer.aerodromes;
  if (!Array.isArray(aerodromes) || !aerodromes.every(icao => typeof icao === 'string')) {
    throw new Error('Malformed frequent aerodromes answer');
  }
  return aerodromes;
}
