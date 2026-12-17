'use strict';

// Marks every answer of a route as not cacheable, also the refusals of the
// middlewares after it: answers with personal data must not stay in a
// browser or proxy cache, e.g. on a shared aerodrome PC.
function noStore(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

module.exports = { noStore };
