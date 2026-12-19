'use strict';

// A value built on its first use and kept after: the adapters of the
// operator check are built from the Admin SDK database on the first
// request, so registering the routes at module load touches no Firebase
// service. A build that throws is not kept; the next use builds again.
function lazy(build) {
  let built = false;
  let value;
  return () => {
    if (!built) {
      value = build();
      built = true;
    }
    return value;
  };
}

module.exports = { lazy };
