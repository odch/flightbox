import { useEffect, useRef, useState } from 'react';
import { useNavigationType } from 'react-router-dom';
import { askForCentralProfile, shouldAskForCentralProfile } from '../../util/centralSignIn';
import { error as logError } from '../../util/log';

/**
 * «Profil» of a pilot whose profile here is empty (`wanted`): they may have
 * saved their data at another aerodrome since this page was opened, so it
 * asks for the pilot app's profile before the form shows (util/
 * centralSignIn askForCentralProfile), which leaves the page and comes back
 * here. True while it asks.
 *
 * Only when the pilot came by a link of the running app (PUSH), never on
 * the page the login sends back to: so it cannot loop, however slow the
 * network. Once for each opening, never after the form was shown, and it
 * never leaves once «Profil» was closed: opened again, the form may show at
 * once (it asked a moment ago), and the pilot types.
 */
const useCentralProfile = (profile: Record<string, unknown> | undefined, wanted: boolean): boolean => {
  const opened = useNavigationType() === 'PUSH';
  // Decided once, when the profile is loaded; null until then
  const asks = useRef<boolean | null>(opened ? null : false);
  if (asks.current === null && profile) {
    // This window and its config, now; opened by the pilot
    asks.current = wanted && shouldAskForCentralProfile(undefined, undefined, undefined, true);
  }
  const ask = asks.current === true;
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    if (!ask) {
      return undefined;
    }
    let open = true;
    askForCentralProfile(undefined, undefined, undefined, () => open)
      .catch(e => {
        logError('Asking for the pilot app\'s profile failed', e);
        return false;
      })
      .then(leaves => {
        if (!leaves && open) {
          setAsked(true);
        }
      });
    return () => {
      open = false;
    };
  }, [ask]);

  return ask && !asked;
};

export default useCentralProfile;
