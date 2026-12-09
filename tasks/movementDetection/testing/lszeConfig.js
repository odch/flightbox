'use strict';

// The LSZE test block of spec §1.1 in the generateServerConfig output shape,
// so specs (and local dry runs) do not depend on the project files.

function lszeDetectionConfig() {
  return {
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
    runways: [
      { name: '12', headingDeg: 120 },
      { name: '30', headingDeg: 300 },
    ],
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
    adsb: {
      enabled: true,
      box: { minLat: 46.95, maxLat: 47.06, minLon: 9.38, maxLon: 9.58 },
      maxAltBaroFt: 5000,
    },
    ogn: { enabled: true, airfieldCode: 'LSZE', maxAgeH: 24 },
    matching: {
      timeToleranceMin: 30,
      absorbBeforeMin: 120,
      absorbAfterMin: 30,
      duplicateWindowS: 300,
    },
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
  };
}

// buildServerConfigFor('lsze', 'test') once stream B is integrated.
function lszeServerConfig({ enabled = true } = {}) {
  const config = {
    project: 'lsze',
    env: 'test',
    firebaseProjectId: 'lsze-test',
    reportApiEnabled: true,
    memberManagement: false,
    movementDetectionEnabled: enabled,
    aerodrome: {
      ICAO: 'LSZE',
      runways: [{ name: '12', type: 'A' }, { name: '30', type: 'A' }],
    },
  };
  if (enabled) {
    config.movementDetection = lszeDetectionConfig();
  }
  return config;
}

module.exports = { lszeDetectionConfig, lszeServerConfig };
