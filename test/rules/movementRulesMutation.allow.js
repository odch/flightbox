'use strict';

// Surviving mutants of movementRulesMutation.js that are equivalent: the
// mutated rules accept no write the movement API can send that the original
// rules reject. Each entry names the site and the conjunct (as the script
// prints them; kind, occurrence and variants narrow it) and says why.
// "Hard to test" is no reason: a mutant that is not equivalent needs a case
// in functions/movements/domain/testing/movementCases.js.
//
// Three kinds of reasons:
//  - evaluation: the next conjunct fails to evaluate exactly where the
//    replaced one is false, and a rule that fails to evaluate denies;
//  - implied: another conjunct of the same rule, or another rule that
//    always applies, refuses every write the replaced one refuses;
//  - derived: the condition is about a value the API never takes from the
//    client but derives (prepareWrite: createdBy is the caller's verified
//    e-mail on a create and the stored one on every update; negativeTimestamp
//    and createdBy_orderKey are derived from dateTime and createdBy), so no
//    write the API sends can make it false while the rest holds. The cases
//    "pilot cannot pick another owner (ignored)", "owner keeps ownership
//    when sending another createdBy", "guest cannot claim an ownerless
//    movement" and "ignoring client server-owned fields" pin that.

const { deployedVariantNames, loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');

const NODES = { departures: '$departure_id', arrivals: '$arrival_id' };

// One entry per movement node (the two nodes have the same rules).
const onBoth = (path, entry) => Object.entries(NODES)
  .map(([node, id]) => ({ ...entry, site: `${node}/${id}/${path}` }));

// Fields whose rule is `newData.isString() && newData.val().length ...`.
const LENGTH_CHECKED = {
  both: ['aircraftType', 'firstname', 'immatriculation', 'lastname', 'location', 'locationName',
    'locationCountry', 'locationTimezone', 'memberNr', 'phone', 'remarks', 'createdBy', 'createdBy_orderKey',
    'customsFormId', 'customsFormUrl', 'email'],
  departures: ['route'],
  arrivals: ['goAroundFeeCode', 'landingFeeCode', 'paymentMethod/invoiceRecipientName'],
};

// Fields whose rule is `newData.isString() && newData.val().matches(...)`.
const PATTERN_CHECKED = {
  both: ['dateTime', 'privacyPolicyAcceptedAt'],
  departures: ['duration'],
  arrivals: [],
};

// Fields whose rule is `newData.isNumber() && newData.val() <op> 0`.
const COMPARED = {
  both: ['mtow', 'negativeTimestamp', 'passengerCount'],
  departures: [],
  arrivals: ['goAroundCount', 'goAroundFeeSingle', 'goAroundFeeTotal', 'landingCount', 'landingFeeSingle',
    'landingFeeTotal'],
};

const perField = (table, entry) => [
  ...table.both.flatMap(field => onBoth(`${field}/.validate`, entry)),
  ...table.departures.map(field => ({ ...entry, site: `departures/${NODES.departures}/${field}/.validate` })),
  ...table.arrivals.map(field => ({ ...entry, site: `arrivals/${NODES.arrivals}/${field}/.validate` })),
];

// The variants with personal access, whose .write rule has the ownership
// conjunct.
const PERSONAL = deployedVariantNames().filter(name => loadVariant(name).policy.personalAccess);

// Why `<createdBy>.val() === auth.token.email` never holds for a missing
// createdBy (or a removed movement) under email_verified, on both sides.
const VERIFIED_ADDRESS = 'the domain owns by a verified address only when it is a non-empty string and never '
  + 'counts a missing createdBy as owned (checkWriteAccess: ownerEmailOf, isOwnedBy; cases "verified empty '
  + 'e-mail updates/deletes a movement stored with an empty createdBy"), and the rules see that same address: '
  + 'authOverrideFor, which the API and these runs use, sends email_verified only next to a non-empty e-mail, '
  + 'so auth.token.email is then a non-empty string';

const write = (conjunct, occurrence, reason, variants) => onBoth('.write', {
  kind: 'conjunct', conjunct, occurrence, reason, ...(variants ? { variants } : {}),
});

module.exports = [
  // Type checks in front of a string or number operation.
  ...perField(LENGTH_CHECKED, {
    conjunct: 'newData.isString()',
    reason: 'evaluation: the rules language has `.length` on strings only; for a number, boolean or object '
      + 'the next conjunct `newData.val().length ...` fails to evaluate and denies. The cases "<field> as a '
      + 'number", "as an object" and "as a boolean" are still rejected by this mutant.',
  }),
  ...perField(PATTERN_CHECKED, {
    conjunct: 'newData.isString()',
    reason: 'evaluation: the rules language has `.matches()` on strings only; for any other value the next '
      + 'conjunct fails to evaluate and denies (cases "dateTime as a number", "privacyPolicyAcceptedAt as a '
      + 'number", "duration as a number" are still rejected).',
  }),
  ...perField(COMPARED, {
    conjunct: 'newData.isNumber()',
    reason: 'evaluation: the rules language compares numbers only with numbers; `newData.val() > 0` (>=, <) '
      + 'fails to evaluate for a string, boolean or object and denies. The cases "<field> as a string" (\'1\', '
      + 'which JavaScript would take as 1), "as a boolean" and "as an object" are still rejected.',
  }),
  ...onBoth('createdBy_orderKey/.validate', {
    conjunct: "newData.parent().child('createdBy').isString()",
    reason: 'derived: prepareWrite writes createdBy_orderKey only when the createdBy of the movement is a '
      + 'string and removes it (null, not validated) otherwise; besides, `+ \'_\'` and beginsWith() fail to '
      + 'evaluate for a missing or non-string createdBy.',
  }),
  ...onBoth('createdBy_orderKey/.validate', {
    conjunct: "newData.val().beginsWith(newData.parent().child('createdBy').val() + '_')",
    reason: 'derived: prepareWrite sets createdBy_orderKey to toOrderKey(createdBy, negativeTimestamp) = '
      + '`${createdBy}_...` from the createdBy the movement is stored with (the caller\'s e-mail on a create, '
      + 'the stored one on an update, which the patch does not change), so it always begins with it.',
  }),
  ...onBoth('.validate', {
    kind: 'required',
    conjunct: "'dateTime'",
    reason: 'derived: negativeTimestamp, also required, is derived from dateTime only (prepareWrite removes it '
      + 'when dateTime is missing or unparseable), so a write without dateTime lacks negativeTimestamp too '
      + 'and hasChildren() still refuses it (cases "missing dateTime", "update removing dateTime").',
  }),

  // The lock, `!lockDate.exists() || L1 || L2 || L3`.
  ...write('newData.exists()', 1,
    'evaluation: in L1 (`!data.exists() && newData.exists() && outside(newData)`) outside(newData) reads '
    + 'newData\'s negativeTimestamp or dateTime, which fails to evaluate when newData does not exist (case '
    + '"lock delete of a movement that does not exist" is still rejected).'),
  ...write('data.exists()', 1,
    'evaluation: in L2 (`data.exists() && !newData.exists() && outside(data)`) outside(data) reads data\'s '
    + 'negativeTimestamp or dateTime, which fails to evaluate when nothing is stored.'),
  ...write('data.exists()', 2,
    'evaluation: in L3 (`data.exists() && newData.exists() && outside(data) && outside(newData)`) '
    + 'outside(data) fails to evaluate when nothing is stored.'),
  ...write('newData.exists()', 2,
    'evaluation: in L3 outside(newData) fails to evaluate when the write removes the movement.'),

  // Ownership (personal access only): admin || O1 || O2 || O3 || O4 || O5.
  ...write('auth !== null', 1,
    'evaluation: every disjunct of the ownership conjunct that personal access adds reads auth.uid or '
    + 'auth.token, which fails to evaluate for a signed-out caller and denies (cases "anonymous create", '
    + '"anonymous update", "anonymous delete" are still rejected).', PERSONAL),
  ...write('!data.exists()', 2,
    'derived: without it O1 (verified, newData.createdBy === e-mail) would also take an update or delete. '
    + 'A delete has no newData.createdBy; an update keeps the stored createdBy, so newData.createdBy === '
    + 'e-mail means data.createdBy === e-mail and O3 accepts that update anyway.', PERSONAL),
  ...write("newData.child('createdBy').exists()", 1,
    'implied: the next conjunct `newData.child(\'createdBy\').val() === auth.token.email` is false for a '
    + `missing createdBy: ${VERIFIED_ADDRESS}.`, PERSONAL),
  ...write("newData.child('createdBy').val() === auth.token.email", 1,
    'derived: on a create prepareWrite sets createdBy to the caller\'s e-mail whenever the caller has one, '
    + 'so a verified caller never creates a movement owned by another address (case "pilot cannot pick '
    + 'another owner (ignored)").', PERSONAL),
  ...write('data.exists()', 3,
    'implied: O3 also requires `data.child(\'createdBy\').exists()`, false when nothing is stored.', PERSONAL),
  ...write('newData.exists()', 3,
    'implied: O3 also requires `newData.child(\'createdBy\').val() === auth.token.email`, false when the '
    + `write removes the movement: ${VERIFIED_ADDRESS}.`, PERSONAL),
  ...write("data.child('createdBy').exists()", 1,
    'implied: the next conjunct `data.child(\'createdBy\').val() === auth.token.email` is false for a '
    + `missing createdBy: ${VERIFIED_ADDRESS}.`, PERSONAL),
  ...write("data.child('createdBy').val() === auth.token.email", 1,
    'derived: an update keeps the stored createdBy (prepareWrite; the patch never holds it), so the '
    + 'remaining `newData.child(\'createdBy\').val() === auth.token.email` of O3 compares the same value '
    + '(cases "pilot updates another pilot movement", "pilot updates an ownerless movement").', PERSONAL),
  ...write("newData.child('createdBy').val() === auth.token.email", 2,
    'derived: an update keeps the stored createdBy (prepareWrite), so the remaining '
    + '`data.child(\'createdBy\').val() === auth.token.email` of O3 compares the same value.', PERSONAL),
  ...write('data.exists()', 4,
    'implied: without it O4 also takes a create by guest or kiosk of an ownerless movement, which O2 '
    + '(`!data.exists() && guest/kiosk && !newData.child(\'createdBy\').exists()`) accepts anyway.', PERSONAL),
  ...write("!data.child('createdBy').exists()", 1,
    'derived: an update keeps the stored createdBy (prepareWrite), so the remaining '
    + '`!newData.child(\'createdBy\').exists()` of O4 refuses an owned movement (case "guest updates an '
    + 'owned movement").', PERSONAL),
  ...write("!newData.child('createdBy').exists()", 2,
    'derived: an update keeps the stored createdBy (prepareWrite), so the remaining '
    + '`!data.child(\'createdBy\').exists()` of O4 checks the same value (case "guest cannot claim an '
    + 'ownerless movement").', PERSONAL),
  ...write('data.exists()', 5,
    'implied: O5 also requires `data.child(\'createdBy\').exists()`, false when nothing is stored.', PERSONAL),
  ...write('!newData.exists()', 2,
    'derived: without it O5 also takes an update by the verified owner of data; such an update keeps the '
    + 'stored createdBy (prepareWrite), so O3 accepts it anyway.', PERSONAL),
  ...write("data.child('createdBy').exists()", 2,
    'implied: the next conjunct `data.child(\'createdBy\').val() === auth.token.email` of O5 is false for a '
    + `missing createdBy: ${VERIFIED_ADDRESS}.`, PERSONAL),
];
