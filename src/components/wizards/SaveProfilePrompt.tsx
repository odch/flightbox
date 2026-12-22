import React, { useEffect, useState } from 'react';
import { connect } from 'react-redux';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';
import MaterialIcon from '../MaterialIcon';
import SuccessMessage from '../SuccessMessage';
import { addAircraft, updateAircraft, saveProfile, loadProfile } from '../../modules/profile';
import { toAircraftsArray, Aircraft } from '../../modules/profile/migration';
import { centralProfileAircraftUrl, hasSignInEmail } from '../../util/centralSignIn';

const Bar = styled.div`
  display: inline-flex;
  align-items: center;
  gap: 0.6em;
  padding: 0.6em 1em;
  margin: 0.5em auto;
  background-color: #fff8e1;
  border: 1px solid #ffe082;
  border-radius: 6px;
  color: #666;
  font-size: 0.9em;
`;

const StarIcon = styled.span`
  color: #e8a735;
  display: flex;
  align-items: center;
`;

const SaveLink = styled.button`
  background: none;
  border: none;
  padding: 0;
  font-family: inherit;
  font-size: inherit;
  font-weight: bold;
  cursor: pointer;
  color: ${props => props.theme.colors.main};
  text-decoration: none;

  &:hover {
    text-decoration: underline;
  }
`;

// «Speichern» for a profile from the pilot app: opens the profile there
// with the aircraft filled in, in a new tab, so this page stays.
const AppLink = styled.a`
  font-weight: bold;
  color: ${props => props.theme.colors.main};
  text-decoration: none;

  &:hover {
    text-decoration: underline;
  }
`;

const DismissButton = styled.button`
  background: none;
  border: none;
  padding: 0.2em;
  cursor: pointer;
  color: #bbb;
  font-size: 1.1em;
  display: flex;
  align-items: center;

  &:hover {
    color: #666;
  }
`;

const SavedMessage = styled(SuccessMessage)`
  margin: 0.5em auto;
`;

interface SaveProfilePromptProps {
  wizardValues: Record<string, any>;
  /**
   * Until the profile is loaded, the page knows neither what it holds nor
   * whether it comes from the pilot app: a save would overwrite it.
   */
  profileLoaded: boolean;
  profileAircrafts: Aircraft[];
  profileHasPersonalData: boolean;
  /**
   * For a profile taken over from the pilot app, which is changed there:
   * the pilot app's aircraft page with the movement's aircraft filled in
   * (centralProfileAircraftUrl). The prompt asks as for any profile, and
   * «Speichern» opens that page instead of saving here.
   */
  appAircraftUrl?: string | null;
  auth: any;
  addAircraft: (aircraft: Aircraft) => void;
  updateAircraft: (index: number, aircraft: Aircraft) => void;
  saveProfile: (values: Record<string, unknown>) => void;
  loadProfile: () => void;
}

const SaveProfilePrompt: React.FC<SaveProfilePromptProps> = ({
  wizardValues,
  profileLoaded,
  profileAircrafts,
  profileHasPersonalData,
  appAircraftUrl = null,
  auth,
  addAircraft,
  updateAircraft,
  saveProfile,
  loadProfile,
}) => {
  const { t } = useTranslation();
  const [state, setState] = useState<'prompt' | 'confirmed' | 'dismissed'>('prompt');
  const [appOpened, setAppOpened] = useState(false);

  // Each time the pilot comes back from the pilot app's tab, the profile
  // is read again: the pilot app sends the profile to this instance before
  // it confirms the aircraft, so the prompt says it is saved and the
  // wizards offer the aircraft.
  useEffect(() => {
    if (!appOpened) {
      return undefined;
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        loadProfile();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [appOpened, loadProfile]);

  if (typeof __CONF__ !== 'undefined' && __CONF__.profileEnabled === false) {
    return null;
  }

  if (!auth || auth.guest || auth.kiosk) {
    return null;
  }

  if (!profileLoaded || state === 'dismissed' || !wizardValues?.immatriculation) {
    return null;
  }

  if (state === 'confirmed') {
    return <SavedMessage>{t('common.saved')}</SavedMessage>;
  }

  const movementAircraft: Aircraft = {
    immatriculation: wizardValues.immatriculation,
    aircraftType: wizardValues.aircraftType || null,
    mtow: wizardValues.mtow ?? null,
    aircraftCategory: wizardValues.aircraftCategory || null,
  };

  const existingIndex = profileAircrafts.findIndex(
    a => a.immatriculation === movementAircraft.immatriculation
  );
  const existing = existingIndex >= 0 ? profileAircrafts[existingIndex] : null;

  const dismissButton = (
    <DismissButton type="button" onClick={() => setState('dismissed')} aria-label="dismiss">
      <MaterialIcon icon="close"/>
    </DismissButton>
  );

  if (appAircraftUrl) {
    if (existing) {
      return appOpened ? <SavedMessage>{t('common.saved')}</SavedMessage> : null;
    }
    return (
      <Bar>
        <StarIcon><MaterialIcon icon="star"/></StarIcon>
        {t('profile.saveAircraftPrompt', { immatriculation: movementAircraft.immatriculation })}
        <AppLink href={appAircraftUrl} target="_blank" rel="noopener noreferrer" onClick={() => setAppOpened(true)}>
          {t('common.save')}
        </AppLink>
        {dismissButton}
      </Bar>
    );
  }

  const aircraftChanged = existing && (
    existing.aircraftType !== movementAircraft.aircraftType ||
    existing.mtow !== movementAircraft.mtow ||
    existing.aircraftCategory !== movementAircraft.aircraftCategory
  );

  // Determine prompt mode
  let promptKey: string | null = null;
  let onConfirm: () => void;

  if (!profileHasPersonalData) {
    // Where the profile has the address of the sign-in, one entered for this
    // movement is not kept
    promptKey = hasSignInEmail(auth) ? 'profile.saveNameAndPhonePrompt' : 'profile.saveDetailsPrompt';
    onConfirm = () => {
      saveProfile({
        firstname: wizardValues.firstname || null,
        lastname: wizardValues.lastname || null,
        email: wizardValues.email || null,
        phone: wizardValues.phone || null,
        memberNr: wizardValues.memberNr || null,
      });
      if (!existing) {
        addAircraft(movementAircraft);
      } else if (aircraftChanged) {
        updateAircraft(existingIndex, movementAircraft);
      }
      setState('confirmed');
    };
  } else if (!existing) {
    promptKey = 'profile.saveAircraftPrompt';
    onConfirm = () => {
      addAircraft(movementAircraft);
      setState('confirmed');
    };
  } else if (aircraftChanged) {
    promptKey = 'profile.updateAircraftPrompt';
    onConfirm = () => {
      updateAircraft(existingIndex, movementAircraft);
      setState('confirmed');
    };
  } else {
    return null;
  }

  return (
    <Bar>
      <StarIcon><MaterialIcon icon="star"/></StarIcon>
      {t(promptKey, { immatriculation: movementAircraft.immatriculation })}
      <SaveLink type="button" onClick={onConfirm}>{t('common.save')}</SaveLink>
      {dismissButton}
    </Bar>
  );
};

const mapStateToProps = (state: any) => {
  const profile = state.profile.profile;
  const aircrafts = toAircraftsArray(profile?.aircrafts) || [];
  const values = state.ui.wizard.values;
  return {
    wizardValues: values,
    profileLoaded: profile !== undefined,
    profileAircrafts: aircrafts,
    profileHasPersonalData: !!(profile?.firstname && profile?.lastname),
    appAircraftUrl: centralProfileAircraftUrl(profile, {
      immatriculation: values?.immatriculation || null,
      aircraftType: values?.aircraftType || null,
      mtow: values?.mtow ?? null,
      aircraftCategory: values?.aircraftCategory || null,
    }),
    auth: state.auth.data,
  };
};

const mapDispatchToProps = {
  addAircraft,
  updateAircraft,
  saveProfile,
  loadProfile,
};

export default connect(mapStateToProps, mapDispatchToProps)(SaveProfilePrompt);
