import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components'
import Centered from '../Centered'
import MaterialIcon from '../MaterialIcon'
import JumpNavigation from '../JumpNavigation'
import VerticalHeaderLayout from '../VerticalHeaderLayout'
import ProfileForm from './ProfileForm'
import AircraftList from './AircraftList'
import PasskeyManager from './PasskeyManager'
import useCentralProfile from './useCentralProfile'
import type { Aircraft } from '../../modules/profile/migration'
import type { Passkey } from '../../modules/auth'
import { openCentralProfile } from '../../util/centralSignIn'

const Content = styled.div`
  padding: 2em;
`;

const FormLayout = styled.div`
  display: flex;
  flex-direction: column;
  gap: 1em;
`;

interface ProfilePageProps {
  profile: Record<string, unknown> | undefined;
  saving: boolean;
  /** The successful saves (state.profile.savedCount), for ProfileForm */
  savedCount: number;
  /**
   * A profile taken over from the pilot app: its profile page there, which
   * opens instead of this one.
   */
  centralEditUrl?: string | null;
  /**
   * An empty profile: the pilot app's, if there is one now, is to take its
   * place before the form shows (useCentralProfile).
   */
  centralProfileWanted?: boolean;
  /** The profile's address is the one the pilot signs in with: shown only */
  emailLocked?: boolean;
  loadProfile: () => void;
  saveProfile: (values: Record<string, unknown>) => void;
  addAircraft: (aircraft: Aircraft) => void;
  updateAircraft: (index: number, aircraft: Aircraft) => void;
  removeAircraft: (index: number) => void;
  passkeysEnabled: boolean;
  passkeys: Passkey[];
  passkeyRegistrationSubmitting: boolean;
  passkeyRegistrationFailure: boolean;
  passkeyRegistrationErrorMessage?: string;
  passkeyRemovalFailure: boolean;
  passkeyRemovalErrorMessage?: string;
  loadPasskeys: () => void;
  registerPasskey: () => void;
  removePasskey: (credentialId: string) => void;
}

const ProfilePage: React.FC<ProfilePageProps> = ({
  profile,
  saving,
  savedCount,
  centralEditUrl = null,
  centralProfileWanted = false,
  emailLocked = false,
  loadProfile,
  saveProfile,
  addAircraft,
  updateAircraft,
  removeAircraft,
  passkeysEnabled,
  passkeys,
  passkeyRegistrationSubmitting,
  passkeyRegistrationFailure,
  passkeyRegistrationErrorMessage,
  passkeyRemovalFailure,
  passkeyRemovalErrorMessage,
  loadPasskeys,
  registerPasskey,
  removePasskey,
}) => {
  const { t } = useTranslation();
  const asking = useCentralProfile(profile, centralProfileWanted);

  useEffect(() => {
    loadProfile();
  }, []);

  useEffect(() => {
    if (centralEditUrl) {
      openCentralProfile(centralEditUrl);
    }
  }, [centralEditUrl]);

  if (!profile || centralEditUrl || asking) {
    return <Centered><MaterialIcon icon="sync" rotate="left"/> {t('profile.loading')}</Centered>;
  }

  return (
    <VerticalHeaderLayout>
      <Content>
        <JumpNavigation/>
        <FormLayout>
          <ProfileForm
            profile={profile}
            saveProfile={saveProfile}
            saving={saving}
            savedCount={savedCount}
            emailLocked={emailLocked}
          />
          <AircraftList
            aircrafts={(profile.aircrafts as Aircraft[]) || []}
            addAircraft={addAircraft}
            updateAircraft={updateAircraft}
            removeAircraft={removeAircraft}
          />
          {passkeysEnabled && (
            <PasskeyManager
              passkeys={passkeys}
              submitting={passkeyRegistrationSubmitting}
              failure={passkeyRegistrationFailure}
              errorMessage={passkeyRegistrationErrorMessage}
              removalFailure={passkeyRemovalFailure}
              removalErrorMessage={passkeyRemovalErrorMessage}
              loadPasskeys={loadPasskeys}
              registerPasskey={registerPasskey}
              removePasskey={removePasskey}
            />
          )}
        </FormLayout>
      </Content>
    </VerticalHeaderLayout>
  );
};

export default ProfilePage;
