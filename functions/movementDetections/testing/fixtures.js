'use strict';

// Synthetic fixtures of the movement detection specs (no real persons or
// aircraft): the generated project config of a detection-enabled tenant and
// small builders.

const DETECTION_CONFIG = Object.freeze({
  timeZone: 'Europe/Zurich',
  referencePoint: { lat: 47.0137, lon: 9.4845 },
  fieldElevationGeomFt: 1830,
  fieldElevationBaroFt: 1620,
  nearRadiusM: 1500,
  lowAglFt: 350,
  segmentGapS: 600,
  stoppedMaxGsKt: 8,
  touchAndGoMaxAglFt: 120,
  runwayTrack: { windowS: 240, minGsKt: 35, maxDistM: 900, maxAglFt: 200, points: 8 },
  runways: [{ name: '12', headingDeg: 120 }, { name: '30', headingDeg: 300 }],
  sectorRingM: 4000,
  departureSectors: [
    { name: 'W', fromDeg: 270, toDeg: 330 },
    { name: 'N', fromDeg: 330, toDeg: 45 },
    { name: 'O', fromDeg: 45, toDeg: 200 },
  ],
  arrivalSectors: [
    { name: 'W', fromDeg: 270, toDeg: 330 },
    { name: 'N', fromDeg: 330, toDeg: 45 },
    { name: 'O', fromDeg: 45, toDeg: 200 },
  ],
  adsb: { enabled: true, box: { minLat: 46.95, maxLat: 47.06, minLon: 9.38, maxLon: 9.58 }, maxAltBaroFt: 5000 },
  ogn: { enabled: true, airfieldCode: 'LSZE', maxAgeH: 24 },
  matching: { timeToleranceMin: 30, absorbBeforeMin: 120, absorbAfterMin: 30, duplicateWindowS: 300 },
  gliders: {
    aerotowed: 'not_expected',
    untowed: 'not_expected',
    selfLaunchRegistrations: [],
    towPlanes: 'daily_count',
    towCountTolerance: 1,
    towPlaneRegistrations: [],
  },
  notExpectedCategories: ['other'],
  retentionDays: 90,
  ognRetentionDays: 7,
});

const projectConfig = (overrides = {}) => ({
  project: 'lsze',
  env: 'test',
  firebaseProjectId: 'lsze-test',
  reportApiEnabled: true,
  memberManagement: false,
  movementDetectionEnabled: true,
  aerodrome: { ICAO: 'LSZE', runways: [{ name: '12', type: 'A' }, { name: '30', type: 'A' }] },
  movementDetection: JSON.parse(JSON.stringify(DETECTION_CONFIG)),
  ...overrides,
});

const DISABLED_CONFIG = Object.freeze({ reportApiEnabled: false, movementDetectionEnabled: false });

const epochS = iso => Date.parse(iso) / 1000;

module.exports = { DETECTION_CONFIG, projectConfig, DISABLED_CONFIG, epochS };
