import {getIdToken} from './firebase';
import {loadSettingList} from '../modules/settings/settingsApi';

// The registrations of a list as a set
function asSet(registrations: unknown[]): Record<string, true> {
  const aircrafts: Record<string, true> = {};
  registrations
    .filter((registration): registration is string => typeof registration === 'string')
    .forEach(registration => {
      aircrafts[registration] = true;
    });
  return aircrafts;
}

// The club and the home-base aircraft through the settings API (every
// signed-in user reads them)
export async function fetch(): Promise<{ club: Record<string, true>; homeBase: Record<string, true> }> {
  const token = await getIdToken();
  const [club, homeBase] = await Promise.all([
    loadSettingList('club-aircraft', 'registrations', token),
    loadSettingList('home-base-aircraft', 'registrations', token),
  ]);
  return {
    club: asSet(club),
    homeBase: asSet(homeBase),
  };
}

export const REGISTRATION_REGEX = /[^A-Z0-9]/g;
