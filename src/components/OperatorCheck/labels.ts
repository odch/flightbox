import objectToArray from '../../util/objectToArray';
import dates from '../../util/dates';
import {
  CloseResolution,
  MatchRow,
  MovementType,
  ReviewReason,
} from '../../modules/movementDetections/types';

export type Translate = (key: string, options?: Record<string, unknown>) => string;

// Enum values are i18n key suffixes (i18next reads ':' and not '_' as
// special, so the underscores of the enums are fine as keys).
export const kindLabelKey = (row: MatchRow): string | null => {
  if (row.kind === 'not_detected' && row.movement) {
    return `operatorCheck.kind.${row.movement.type}`;
  }
  if (row.detectionKind) {
    return `operatorCheck.kind.${row.detectionKind}`;
  }
  if (row.movement) {
    return `operatorCheck.kind.${row.movement.type}`;
  }
  return null;
};

export const movementTypeLabelKey = (type: MovementType): string => `operatorCheck.kind.${type}`;

export const sourceLabelKey = (sources: MatchRow['sources']): string | null => {
  const adsb = !!(sources && sources.adsb);
  const ogn = !!(sources && sources.ogn);
  if (adsb && ogn) {
    return 'operatorCheck.sources.both';
  }
  if (adsb) {
    return 'operatorCheck.sources.adsb';
  }
  if (ogn) {
    return 'operatorCheck.sources.ogn';
  }
  return null;
};

export const statusLabelKey = (status: string): string => `operatorCheck.status.${status}`;
export const resolutionLabelKey = (resolution: string): string => `operatorCheck.resolution.${resolution}`;
export const reasonLabelKey = (reason: string): string => `operatorCheck.reason.${reason}`;
export const notExpectedLabelKey = (reason: string): string => `operatorCheck.notExpected.${reason}`;

export const CLOSE_RESOLUTIONS: CloseResolution[] = ['not_required', 'false_alarm'];

export const CLOSE_REASONS: Record<CloseResolution, ReviewReason[]> = {
  not_required: ['rescue_police', 'exempt', 'other'],
  false_alarm: ['wrong_aircraft', 'no_movement', 'duplicate', 'other'],
};

// The movement types a row can be linked to (the server checks the same):
// takeoff → departure, landing → arrival, touch-and-go → either, tow plane
// aggregates → arrivals (aerotows are recorded as one circuits arrival).
export const compatibleMovementTypes = (row: MatchRow): MovementType[] => {
  switch (row.detectionKind) {
    case 'takeoff':
      return ['departure'];
    case 'landing':
    case 'mixed':
      return ['arrival'];
    default:
      return ['departure', 'arrival'];
  }
};

const ADDRESS_TYPE_LABELS: Record<string, string> = {
  icao: 'ICAO',
  flarm: 'FLARM',
  ogn: 'OGN',
};

export const addressLabel = (row: MatchRow): string | null =>
  row.address
    ? `${ADDRESS_TYPE_LABELS[row.addressType || 'icao'] || 'ICAO'} ${row.address}`
    : null;

// Label of a route name from the aerodrome config, else the name itself.
export const routeLabel = (name: string | undefined): string => {
  if (!name) {
    return '';
  }
  const aerodrome = typeof __CONF__ !== 'undefined' && __CONF__ ? __CONF__.aerodrome : null;
  const routes = aerodrome
    ? [aerodrome.departureRoutes, aerodrome.arrivalRoutes]
      .filter(list => list && typeof list === 'object')
      .flatMap(list => objectToArray(list) as any[])
    : [];
  const route = routes.find(r => r && r.name === name);
  return route && route.label ? String(route.label) : name;
};

export const detectionIdsOf = (row: MatchRow): string[] => Object.keys(row.detectionIds || {});

// "admin@example.ch am 14.07.2026 10:42", or without the email when the
// actor carries only a uid.
export const reviewedText = (
  t: Translate,
  by: {email?: string} | undefined,
  at: number | undefined
): string | null => {
  if (typeof at !== 'number') {
    return null;
  }
  const local = dates.isoUtcToLocal(new Date(at).toISOString());
  const params = {date: dates.formatDate(local.date), time: local.time};
  return by && by.email
    ? t('operatorCheck.row.reviewedBy', {...params, email: by.email})
    : t('operatorCheck.row.reviewedAt', params);
};
