export const LOAD_HELP_TEXT = 'LOAD_HELP_TEXT' as const;
export const HELP_TEXT_LOADED = 'HELP_TEXT_LOADED' as const;
export const HELP_TEXT_LOAD_FAILED = 'HELP_TEXT_LOAD_FAILED' as const;
export const SAVE_HELP_TEXT = 'SAVE_HELP_TEXT' as const;
export const SAVE_HELP_TEXT_SUCCESS = 'SAVE_HELP_TEXT_SUCCESS' as const;
export const SAVE_HELP_TEXT_FAILURE = 'SAVE_HELP_TEXT_FAILURE' as const;

export type HelpTextAction =
  | { type: typeof LOAD_HELP_TEXT }
  | { type: typeof HELP_TEXT_LOADED; payload: { text: string | null } }
  | { type: typeof HELP_TEXT_LOAD_FAILED }
  | { type: typeof SAVE_HELP_TEXT; payload: { text: string | null } }
  | { type: typeof SAVE_HELP_TEXT_SUCCESS; payload: { text: string | null } }
  | { type: typeof SAVE_HELP_TEXT_FAILURE };

export function loadHelpText() {
  return { type: LOAD_HELP_TEXT };
}

export function helpTextLoaded(text: string | null) {
  return { type: HELP_TEXT_LOADED, payload: { text } };
}

export function helpTextLoadFailed() {
  return { type: HELP_TEXT_LOAD_FAILED };
}

// null (or an empty text) removes the text
export function saveHelpText(text: string | null) {
  return { type: SAVE_HELP_TEXT, payload: { text } };
}

// With the text as the server stored it
export function saveHelpTextSuccess(text: string | null) {
  return { type: SAVE_HELP_TEXT_SUCCESS, payload: { text } };
}

export function saveHelpTextFailure() {
  return { type: SAVE_HELP_TEXT_FAILURE };
}
