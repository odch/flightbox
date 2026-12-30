'use strict';

const { initializeApp } = require('firebase-admin/app');

const dbUrl = process.env.RTDB_URL;
const dbInstance = process.env.RTDB_INSTANCE;

initializeApp({
  databaseURL: dbUrl || (dbInstance ? `https://${dbInstance}.firebaseio.com` : undefined),
});

const { scheduledAerodromesUpdate } = require('./updateAerodromes');
const { scheduledAircraftListUpdate } = require('./updateAircraftList');
const enrichMovements = require('./enrichMovements');

const { readDeployedFeatures } = require('./projectConfig');

// Whether the instance runs without Firebase Authentication
// (firebaseAuth: false, see projects/Configuration.md), decided once here
// from the generated config without the project check, as the movement
// detection below (deploy discovery may run without GCLOUD_PROJECT). Then
// the e-mail code and passkey functions, which sign in with Firebase
// Authentication, are not exported (nor loaded), and the scheduled
// cleanupExpiredSessions removes the expired instance sessions. The
// handlers (the auth sign-ins, the rotation triggers, the api function,
// the test sign-in) decide by api/http/authMode.js configuredAuthMode,
// which is session mode wherever this is, so nothing exported in that
// mode calls Firebase Authentication.
// Deploy note: CI deploys the functions without --force and
// non-interactive, so a deploy that would have to delete the functions
// no longer exported aborts: delete them by hand first
// (projects/Configuration.md, firebaseAuth).
const firebaseAuthEnabled = readDeployedFeatures().firebaseAuth !== false;

const auth = require('./auth');
const {
  revokeKioskSessionsOnTokenRotation,
  revokeGuestSessionsOnTokenRotation,
} = require('./auth/revokeSharedSessionsOnTokenRotation');
const api = require('./api');
const { isPprEnabled } = require('./ppr/enabled');
const webhook = require('./webhook');
const associatedMovementsTriggers = require('./associatedMovements/setAssociatedMovementsTriggers');
// The change marker the web app's movement list polls.
const movementChangeTriggers = require('./movements/triggers/movementChanges');
const invoiceRecipientsTrigger = require('./invoiceRecipients/invoiceRecipientsTrigger');
const selfDeclarationEmailsTrigger = require('./customs/selfDeclarationEmailsTrigger');
const homebasedAircraftTrigger = require('./homebasedAircraft/homebasedAircraftTrigger');
const updateArrivalPaymentStatus = require('./updateArrivalPaymentStatus');
const { computeArrivalFeesOnWrite } = require('./fees/computeArrivalFees');
const { deriveLockDateIsoOnWrite } = require('./deriveLockDateIso');

exports.auth = auth;
if (firebaseAuthEnabled) {
  // The e-mail code and the passkeys sign in with Firebase Authentication
  exports.generateSignInCode = require('./auth/generateSignInCode').generateSignInCode;
  exports.verifySignInCode = require('./auth/verifySignInCode').verifySignInCode;
  exports.cleanupExpiredSignInCodes = require('./auth/cleanupExpiredSignInCodes').cleanupExpiredSignInCodes;
  exports.generateWebauthnRegistrationOptions = require('./auth/generateRegistrationOptions').generateWebauthnRegistrationOptions;
  exports.verifyWebauthnRegistration = require('./auth/verifyRegistration').verifyWebauthnRegistration;
  exports.generateWebauthnAuthenticationOptions = require('./auth/generateAuthenticationOptions').generateWebauthnAuthenticationOptions;
  exports.verifyWebauthnAuthentication = require('./auth/verifyAuthentication').verifyWebauthnAuthentication;
  exports.removeWebauthnCredential = require('./auth/removePasskey').removeWebauthnCredential;
  exports.cleanupExpiredWebauthnChallenges = require('./auth/cleanupExpiredWebauthnChallenges').cleanupExpiredWebauthnChallenges;
}
exports.revokeKioskSessionsOnTokenRotation = revokeKioskSessionsOnTokenRotation;
exports.revokeGuestSessionsOnTokenRotation = revokeGuestSessionsOnTokenRotation;
exports.api = api;
exports.webhook = webhook;
exports.setAssociatedMovementOnCreatedDeparture = associatedMovementsTriggers.setAssociatedMovementOnCreatedDeparture;
exports.setAssociatedMovementOnCreatedArrival = associatedMovementsTriggers.setAssociatedMovementOnCreatedArrival;
exports.setAssociatedMovementOnUpdatedDeparture = associatedMovementsTriggers.setAssociatedMovementOnUpdatedDeparture;
exports.setAssociatedMovementOnUpdatedArrival = associatedMovementsTriggers.setAssociatedMovementOnUpdatedArrival;
exports.movementChangesOnDepartureWrite = movementChangeTriggers.movementChangesOnDepartureWrite;
exports.movementChangesOnArrivalWrite = movementChangeTriggers.movementChangesOnArrivalWrite;
exports.movementChangesOnAssociationWrite = movementChangeTriggers.movementChangesOnAssociationWrite;

exports.scheduledAerodromesUpdate = scheduledAerodromesUpdate;
exports.scheduledAircraftListUpdate = scheduledAircraftListUpdate;
exports.setAssociatedMovementOnDeletedDeparture = associatedMovementsTriggers.setAssociatedMovementOnDeletedDeparture;
exports.setAssociatedMovementOnDeletedArrival = associatedMovementsTriggers.setAssociatedMovementOnDeletedArrival;
exports.updateCustomsInvoiceRecipientsOnUpdate = invoiceRecipientsTrigger.updateCustomsInvoiceRecipientsOnUpdate;
exports.updateCustomsSelfDeclarationEmailsOnUpdate = selfDeclarationEmailsTrigger.updateCustomsSelfDeclarationEmailsOnUpdate;
exports.updateCustomsHomebasedAircraftOnUpdate = homebasedAircraftTrigger.updateCustomsHomebasedAircraftOnUpdate;

exports.enrichDepartureOnCreate = enrichMovements.enrichDepartureOnCreate;
exports.enrichDepartureOnUpdate = enrichMovements.enrichDepartureOnUpdate;
exports.enrichArrivalOnCreate = enrichMovements.enrichArrivalOnCreate;
exports.enrichArrivalOnUpdate = enrichMovements.enrichArrivalOnUpdate;

exports.updateArrivalPaymentStatusOnCardPaymentUpdate = updateArrivalPaymentStatus.updateArrivalPaymentStatusOnCardPaymentUpdate;

exports.computeArrivalFeesOnWrite = computeArrivalFeesOnWrite;

exports.deriveLockDateIsoOnWrite = deriveLockDateIsoOnWrite;

if (!firebaseAuthEnabled) {
  // Expired instance sessions, and the counterpart limits that
  // cleanupExpiredSignInCodes prunes otherwise
  exports.cleanupExpiredSessions = require('./auth/cleanupExpiredSessions').cleanupExpiredSessions;
}

// PPR is enabled per aerodrome (`ppr` in projects/<name>.json); see
// functions/ppr/enabled.js. The PPR routes in the api function follow the
// same flag.
if (isPprEnabled()) {
  const { scheduledPprCleanup } = require('./ppr/cleanup');
  exports.scheduledPprCleanup = scheduledPprCleanup;
}

let privacyFunctionsEnabled = false;
try {
  privacyFunctionsEnabled = require('./privacy-config.generated.js');
} catch (e) {
  // Generated file is written by the deploy workflow; absent in local
  // dev and unit tests, where the retention jobs should stay disabled.
  if (e.code !== 'MODULE_NOT_FOUND') throw e;
}

if (privacyFunctionsEnabled) {
  const { scheduledAnonymizeMovements } = require('./anonymizeMovements');
  const { scheduledCleanupMessages } = require('./cleanupMessages');
  const privacyPolicyUrlTrigger = require('./customs/privacyPolicyUrlTrigger');
  exports.scheduledAnonymizeMovements = scheduledAnonymizeMovements;
  exports.scheduledCleanupMessages = scheduledCleanupMessages;
  // Admins set the link in the privacy settings
  exports.updateCustomsPrivacyPolicyUrlOnUpdate = privacyPolicyUrlTrigger.updateCustomsPrivacyPolicyUrlOnUpdate;
  exports.updateCustomsPrivacyPolicyUrlOnPublish = privacyPolicyUrlTrigger.updateCustomsPrivacyPolicyUrlOnPublish;
}

// Movement detection ("Abgleich"): only tenants whose generated config has
// movementDetectionEnabled get these functions. Read without the project
// check at module load (deploy discovery); every handler checks
// loadProjectConfig() again at runtime.
if (readDeployedFeatures().movementDetectionEnabled) {
  const movementDetectionTriggers = require('./movementDetections/triggers');
  const { scheduledCleanupMovementDetections } = require('./movementDetections/cleanup');
  exports.movementDetectionsOnDepartureWrite = movementDetectionTriggers.movementDetectionsOnDepartureWrite;
  exports.movementDetectionsOnArrivalWrite = movementDetectionTriggers.movementDetectionsOnArrivalWrite;
  exports.scheduledCleanupMovementDetections = scheduledCleanupMovementDetections;
}

// The test email-token endpoint mints a custom token for a fixed test
// user (with firebaseAuth: false a session of the test address), so it
// must only ever be deployed to the cypress-testing project.
// The generated flag is read at module load (during deploy source
// analysis), unlike process.env which is applied only at runtime; see
// functions/package.json `deploy:cypress`.
let testFunctionsEnabled = false;
try {
  testFunctionsEnabled = require('./test-config.generated.js');
} catch (e) {
  if (e.code !== 'MODULE_NOT_FOUND') throw e;
}

if (testFunctionsEnabled) {
  const { createTestEmailToken } = require('./auth/createTestEmailToken');
  exports.createTestEmailToken = createTestEmailToken;
}
