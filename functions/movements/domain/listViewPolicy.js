'use strict';

// What the list view of others' movements holds on a project
// (listView.js), from the generated functions config:
//   maskContactInformation  the app masks e-mail and phone of others
//   memberManagement        the app shows the member number
//   sharedAccess            loginForm is not 'email': every login gets the
//                           customs action on every row
// A missing or mistyped flag throws, so a config without it fails loudly
// instead of showing more than the app does. Pure.

const FLAGS = Object.freeze(['maskContactInformation', 'memberManagement']);

/** Pure. {maskContactInformation, memberManagement, sharedAccess}, frozen. */
function buildListViewPolicy(config) {
  if (config === null || typeof config !== 'object') {
    throw new TypeError('List view policy: config must be an object');
  }
  FLAGS.forEach(flag => {
    if (typeof config[flag] !== 'boolean') {
      throw new TypeError(`List view policy: ${flag} must be a boolean`);
    }
  });
  if (typeof config.loginForm !== 'string') {
    throw new TypeError('List view policy: loginForm must be a string');
  }
  return Object.freeze({
    maskContactInformation: config.maskContactInformation,
    memberManagement: config.memberManagement,
    sharedAccess: config.loginForm !== 'email',
  });
}

module.exports = { buildListViewPolicy };
