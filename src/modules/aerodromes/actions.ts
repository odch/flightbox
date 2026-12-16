export const LOAD_AERODROMES = 'LOAD_AERODROMES' as const;
export const SET_AERODROMES_LOADING = 'SET_AERODROMES_LOADING' as const;
export const AERODROMES_LOADED = 'AERODROMES_LOADED' as const;
export const LOAD_AERODROMES_FAILED = 'LOAD_AERODROMES_FAILED' as const;

// An aerodrome, keyed by its ICAO code (LSZT)
export interface AerodromeItem {
  key: string;
  name?: string;
  country?: string;
  timezone?: string;
}

export type AerodromesAction =
  | { type: typeof LOAD_AERODROMES }
  | { type: typeof SET_AERODROMES_LOADING }
  | { type: typeof AERODROMES_LOADED; payload: { aerodromes: AerodromeItem[] } }
  | { type: typeof LOAD_AERODROMES_FAILED };

export function loadAerodromes() {
  return {
    type: LOAD_AERODROMES,
  };
}

export function setAerodromesLoading() {
  return {
    type: SET_AERODROMES_LOADING,
  };
}

export function aerodromesLoaded(aerodromes: AerodromeItem[]) {
  return {
    type: AERODROMES_LOADED,
    payload: {
      aerodromes,
    },
  };
}

export function loadAerodromesFailed() {
  return {
    type: LOAD_AERODROMES_FAILED,
  };
}
