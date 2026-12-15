import { connect } from 'react-redux';
import { loadPasskeys, registerPasskey } from '../modules/auth';
import PostLoginPasskeyPrompt from '../components/PostLoginPasskeyPrompt';
import { centralProfileEditUrl } from '../util/centralSignIn';
import { RootState } from '../modules';

// A pilot whose profile is the pilot app's (centralProfileEditUrl) signs in
// with that account and its passkeys: no passkey of their own here. Where
// the instance keeps profiles, that is known once the profile is loaded.
const hasOwnProfile = (state: RootState): boolean =>
  __CONF__.profileEnabled === false
  || (state.profile.profile !== undefined && centralProfileEditUrl(state.profile.profile) === null);

const mapStateToProps = (state: RootState) => {
  const auth = state.auth;
  const data: any = auth && auth.data;
  const authenticated = !!(auth && auth.authenticated);
  const isRealUser = authenticated && data && data.uid && !data.guest && !data.kiosk;
  const passkeys = (auth && auth.passkeys) || [];
  const show = __CONF__.passkeysEnabled === true && isRealUser && passkeys.length === 0 && hasOwnProfile(state);

  return {
    show,
    submitting: (auth && auth.passkeyRegistration && auth.passkeyRegistration.submitting) || false,
    failure: (auth && auth.passkeyRegistration && auth.passkeyRegistration.failure) || false,
  };
};

const mapActionCreators = {
  loadPasskeys,
  registerPasskey,
};

export default connect(mapStateToProps, mapActionCreators)(PostLoginPasskeyPrompt);
