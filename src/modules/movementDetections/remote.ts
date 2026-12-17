import {equalTo, get, limitToLast, orderByChild, query} from 'firebase/database';
import firebase from '../../util/firebase';

export const RECENT_LIMIT = 10;

// The most recent movements of an aircraft (admin only; uses the existing
// immatriculation index).
export function loadRecentByImmatriculation(path: string, immatriculation: string) {
  return get(query(
    firebase(path),
    orderByChild('immatriculation'),
    equalTo(immatriculation),
    limitToLast(RECENT_LIMIT)
  ));
}
