export const LOAD_AIRCRAFTS = 'LOAD_AIRCRAFTS' as const;
export const SET_AIRCRAFTS_LOADING = 'SET_AIRCRAFTS_LOADING' as const;
export const AIRCRAFTS_LOADED = 'AIRCRAFTS_LOADED' as const;
export const LOAD_AIRCRAFTS_FAILED = 'LOAD_AIRCRAFTS_FAILED' as const;

// An aircraft of the register, keyed by its registration (HBKOF)
export interface AircraftItem {
  key: string;
  type?: string;
  category?: string;
  mtow?: number;
}

export type AircraftsAction =
  | { type: typeof LOAD_AIRCRAFTS }
  | { type: typeof SET_AIRCRAFTS_LOADING }
  | { type: typeof AIRCRAFTS_LOADED; payload: { aircrafts: AircraftItem[] } }
  | { type: typeof LOAD_AIRCRAFTS_FAILED };

export function loadAircrafts() {
  return {
    type: LOAD_AIRCRAFTS,
  };
}

export function setAircraftsLoading() {
  return {
    type: SET_AIRCRAFTS_LOADING,
  };
}

export function aircraftsLoaded(aircrafts: AircraftItem[]) {
  return {
    type: AIRCRAFTS_LOADED,
    payload: {
      aircrafts,
    },
  };
}

export function loadAircraftsFailed() {
  return {
    type: LOAD_AIRCRAFTS_FAILED,
  };
}
