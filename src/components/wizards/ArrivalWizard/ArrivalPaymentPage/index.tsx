import React, {useEffect} from 'react'
import {useTranslation} from 'react-i18next'
import {useParams} from 'react-router-dom'
import Finish from '../../../../containers/ArrivalFinishContainer'
import Centered from '../../../Centered'
import MaterialIcon from '../../../MaterialIcon'
import VerticalHeaderLayout from '../../../VerticalHeaderLayout'

// The page of an arrival's landing fee, also where the online payment
// returns to (?success=true, ?cancel=true). The payment itself comes from
// the payment API; the arrival is loaded for its fee breakdown only. Guest
// and kiosk sessions do without it: where access is personal the API gives
// them no movement, and the failed load would send them to the start page.
const ArrivalPaymentPage = (props: any) => {
  const {t} = useTranslation();
  const {key} = useParams<{key?: string}>();
  const {
    loadLockDate,
    loadAircraftSettings,
    initMovement,
    editMovement,
    initNewMovement,
    leaveWizard,
    wizard,
    lockDateLoading,
    finish,
    auth,
  } = props;
  const authData = auth && auth.data;
  const paymentOnly = !!key && !!authData && (authData.guest === true || authData.kiosk === true);

  useEffect(() => {
    if (paymentOnly) {
      return undefined;
    }
    loadLockDate();
    loadAircraftSettings();
    if (typeof initMovement === 'function') {
      initMovement();
    } else if (key) {
      editMovement('arrival', key);
    } else {
      initNewMovement();
    }
    // A load for this page that is still running must not initialize the
    // next wizard (sagas: initWizard).
    return () => {
      if (typeof leaveWizard === 'function') {
        leaveWizard();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!paymentOnly && (wizard.initialized !== true || lockDateLoading === true)) {
    return <Centered><MaterialIcon icon="sync" rotate="left"/> {t('common.loading')}</Centered>;
  }

  return (
    <VerticalHeaderLayout>
      <Finish finish={finish} itemKey={key}/>
    </VerticalHeaderLayout>
  )
}

export default ArrivalPaymentPage
