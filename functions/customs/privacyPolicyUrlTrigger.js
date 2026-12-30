const { onValueWritten } = require('firebase-functions/v2/database')
const { defineString } = require('firebase-functions/params')
const { privacyPolicyUrlOf } = require('../pilotApp/domain/appConfig')
const { syncToCustoms } = require('./syncToCustoms')

const RTDB_INSTANCE = defineString('RTDB_INSTANCE')
const RTDB_REGION = defineString('RTDB_REGION', { default: 'europe-west1' })

const instanceOpt = `{{ params.${RTDB_INSTANCE.name} }}`
const regionOpt = `{{ params.${RTDB_REGION.name} }}`

const PRIVACY_POLICY_URL_PATH = '/settings/privacyPolicyUrl'

// Changes each time admins publish the policy built by Flightbox
// (functions/settings/domain/privacyPolicy.js)
const PUBLISHED_AT_PATH = '/settings/privacyPolicy/publishedAt'

// The customs app shows the link to pilots before they submit a declaration
const pushPrivacyPolicyUrl = () => syncToCustoms({
  sourcePath: PRIVACY_POLICY_URL_PATH,
  endpoint: '/api/privacy-policy-url',
  statusKey: 'privacyPolicyUrl',
  buildBody: value => ({ url: privacyPolicyUrlOf(value) }),
  label: 'privacy policy link',
})

const triggerOn = ref => onValueWritten(
  { region: regionOpt, instance: instanceOpt, ref },
  async () => {
    await pushPrivacyPolicyUrl()
  }
)

module.exports.updateCustomsPrivacyPolicyUrlOnUpdate = triggerOn(PRIVACY_POLICY_URL_PATH)

// Publishing again leaves the link as it is, but pushes it again: after a
// failed push, or when it was published before the customs app was set up.
// The first time both triggers run, which is harmless (an idempotent PUT).
module.exports.updateCustomsPrivacyPolicyUrlOnPublish = triggerOn(PUBLISHED_AT_PATH)
