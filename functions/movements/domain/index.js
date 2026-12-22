'use strict';

// Movement domain core: pure functions, no Firebase. Decides who may write,
// read in full (fullView) and delete (decideDelete) which movement, and
// what a valid movement is. Since PR I3c no client reads or writes the
// Realtime Database (its rules lock every client out), so the API's use
// cases, with these decisions, are the only gate. The checks began as a
// copy of the database rules the clients wrote under until then; the case
// tables of testing/ now define them.
// checkAppRules adds what the app's wizard requires; decideDelete what the
// app enforces on a delete beyond the write rules. The
// list* modules decide what the web app's movement list holds for a caller
// (scope, window, views), masking and frequentAerodromes port the app's.

const { buildMovementPolicy } = require('./policy');
const { validateMovement, MOVEMENT_TYPES, PAYMENT_METHODS } = require('./validateMovement');
const { checkWriteAccess, isOwnerOrAdmin, mayActAsWriter } = require('./checkWriteAccess');
const { checkAppRules } = require('./checkAppRules');
const { readAccess } = require('./readAccess');
const { toReadView } = require('./readView');
const { associatedMovementView } = require('./associatedMovementView');
const { prepareWrite, SERVER_OWNED } = require('./prepareWrite');
const { toOrderKey } = require('./orderKey');
const { REASONS, CODES } = require('./reasons');
const { mayReadInFull, toFullView, FULL_VIEW_FIELDS } = require('./fullView');
const { decideDelete, isSharedSession } = require('./decideDelete');
const { LIST_LIMITS, LIST_REASONS, parseListQuery, parseNoQuery } = require('./listQuery');
const {
  timeOfRow, byNewest, isListable, isOwnListable, frontierMs, cutWindow, mergeTies,
} = require('./listWindow');
const {
  LIST_SCOPES, isListOwner, isVerifiedOwner, listScopeOf, scopeNeedsLoginAdmin,
} = require('./listScope');
const { buildListViewPolicy } = require('./listViewPolicy');
const { LIST_VIEW_FIELDS, toListView, toListRow } = require('./listView');
const { maskEmail, maskPhone, maskText } = require('./masking');
const { frequentAerodromesOf } = require('./frequentAerodromes');

module.exports = {
  buildMovementPolicy,
  validateMovement,
  checkWriteAccess,
  isOwnerOrAdmin,
  mayActAsWriter,
  checkAppRules,
  readAccess,
  toReadView,
  mayReadInFull,
  toFullView,
  FULL_VIEW_FIELDS,
  decideDelete,
  isSharedSession,
  associatedMovementView,
  prepareWrite,
  toOrderKey,
  MOVEMENT_TYPES,
  PAYMENT_METHODS,
  SERVER_OWNED,
  REASONS,
  CODES,
  LIST_LIMITS,
  LIST_REASONS,
  parseListQuery,
  parseNoQuery,
  timeOfRow,
  byNewest,
  isListable,
  isOwnListable,
  frontierMs,
  cutWindow,
  mergeTies,
  LIST_SCOPES,
  isListOwner,
  isVerifiedOwner,
  listScopeOf,
  scopeNeedsLoginAdmin,
  buildListViewPolicy,
  LIST_VIEW_FIELDS,
  toListView,
  toListRow,
  maskEmail,
  maskPhone,
  maskText,
  frequentAerodromesOf,
};
