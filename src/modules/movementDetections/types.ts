// Shapes of the RTDB node /movementDetections/days/<date> as written by the
// functions (see the movement detection spec, section 2). RTDB stores no
// empty objects, so every optional field and every map may be absent.

export type DetectionSource = 'adsb' | 'ogn';
export type DetectionKind = 'takeoff' | 'landing' | 'touch_and_go';
export type MovementType = 'departure' | 'arrival';

export type ReviewStatus = 'open' | 'in_clarification' | 'done';
export type ReviewResolution = 'recorded' | 'linked' | 'not_required' | 'false_alarm';
export type CloseResolution = 'not_required' | 'false_alarm';
export type ReviewReason =
  | 'rescue_police'
  | 'exempt'
  | 'wrong_aircraft'
  | 'no_movement'
  | 'duplicate'
  | 'other';

// `email` is absent when the admin token carries no email claim.
export interface By {
  uid: string;
  email?: string;
}

export interface RowReview {
  status: ReviewStatus;
  resolution?: ReviewResolution;
  reason?: ReviewReason;
  note?: string;
  updatedAt?: number;
  updatedBy?: By;
}

export interface SourceCoverage {
  startAt?: string;
  endAt?: string;
  complete?: boolean;
  scannedTraces?: number;
  aircraft?: number;
  flights?: number;
  devicesDropped?: number;
}

export interface SourceMeta {
  ingestedAt?: number;
  schemaVersion?: number;
  count?: number;
  coverage?: SourceCoverage;
  purgedAt?: number;
}

export interface MovementRef {
  type: MovementType;
  key: string;
  dateTime: string;
  localTime: string;
  immatriculation: string;
  runway?: string;
  route?: string;
  landingCount?: number;
  goAroundCount?: number;
  flightType?: string;
  aircraftType?: string;
}

export interface Prefill {
  movementType: MovementType;
  date: string;
  time: string;
  immatriculation?: string;
  aircraftType?: string;
  runway?: string;
  departureRoute?: string;
  arrivalRoute?: string;
  location?: string;
  landingCount?: number;
  flightType?: string;
}

export type RowKind =
  | 'matched'
  | 'missing'
  | 'count_differs'
  | 'not_expected'
  | 'not_detected'
  | 'superseded';

export type RowStatus = 'open' | 'in_clarification' | 'done' | 'matched' | 'none';

export type RowResolution = ReviewResolution | 'auto' | 'not_expected';

export interface MatchRow {
  kind: RowKind;
  status: RowStatus;
  resolution?: RowResolution;
  reason?: ReviewReason;
  note?: string;
  reviewedAt?: number;
  reviewedBy?: By;
  linkLost?: boolean;
  sortTime: string;
  localTime: string;
  detectionKind?: DetectionKind | 'mixed';
  registration?: string;
  address?: string;
  addressType?: 'icao' | 'flarm' | 'ogn';
  aircraftType?: string;
  runway?: string;
  sector?: string;
  sources?: Partial<Record<DetectionSource, true>>;
  detectionIds?: Record<string, true>;
  review?: RowReview;
  movement?: MovementRef;
  movements?: Record<string, MovementRef>;
  counts?: { recordedLandings: number; detectedLandings: number };
  deviations?: {
    timeDiffMin?: number;
    runway?: { recorded: string; detected: string };
    route?: { recorded: string; detected: string };
    partial?: 'takeoff' | 'landing';
  };
  towPlane?: boolean;
  notExpectedReason?: 'aerotowed' | 'untowed_glider' | 'category';
  prefill?: Prefill;
}

export interface MatchSummary {
  detected: number;
  matched: number;
  missing: number;
  notExpected: number;
  notDetected: number;
  superseded: number;
  open: number;
  inClarification: number;
  done: number;
  coverage: { recorded: number; withDetection: number };
}

export interface DayMatch {
  rows?: Record<string, MatchRow>;
  groups?: Record<string, unknown>;
  movements?: Record<string, unknown>;
  summary?: MatchSummary;
  computedAt?: number;
}

export interface DayData {
  sources?: Partial<Record<DetectionSource, SourceMeta>>;
  detections?: Record<string, unknown>;
  match?: DayMatch;
}

export type RowFilter = 'open' | 'in_clarification' | 'done' | 'matching' | 'all';

export type OperatorAction = 'contact' | 'close' | 'reopen' | 'link' | 'recorded' | 'unlink';

export interface PerformActionPayload {
  action: OperatorAction;
  detectionIds: string[];
  note?: string;
  resolution?: CloseResolution;
  reason?: ReviewReason;
  movement?: { type: MovementType; key: string };
}

export type ActionErrorCode = 'invalid_request' | 'forbidden' | 'conflict' | 'failed';

// 'linkAfterSave': the movement recorded from a row was saved, but linking
// it to the detections failed (the operator links it by hand).
export type ActionErrorOrigin = 'linkAfterSave';

export interface ActionError {
  key: string;
  code: ActionErrorCode;
  origin?: ActionErrorOrigin;
}

// Hint for the operator who wants to contact the pilot of an unrecorded
// movement: names and emails only (no phone numbers).
export interface PilotHint {
  firstname?: string;
  lastname?: string;
  email?: string;
  lastDate: string;
}

export interface PilotsEntry {
  loading: boolean;
  data?: PilotHint[];
  error?: boolean;
}

export interface LinkCandidate {
  type: MovementType;
  key: string;
  time: string;
  immatriculation: string;
  runway?: string;
  route?: string;
  landingCount?: number;
}

export interface LinkCandidatesState {
  date: string | null;
  loading: boolean;
  data: LinkCandidate[];
}

export interface PendingRecord {
  date: string;
  rowId: string;
  movementType: MovementType;
  detectionIds: string[];
}

export const OPERATOR_CHECK_PATH = '/admin?tab=operator-check' as const;

export interface ReturnTo {
  path: typeof OPERATOR_CHECK_PATH;
  movementType: MovementType;
  rowId?: string;
  key?: string;
}

export interface MovementDetectionsState {
  date: string;
  filter: RowFilter;
  day: { loading: boolean; data: DayData | null };
  pendingActions: Record<string, true>;
  actionError: ActionError | null;
  pilots: Record<string, PilotsEntry>;
  linkCandidates: LinkCandidatesState;
  pendingRecord: PendingRecord | null;
  returnTo: ReturnTo | null;
}
